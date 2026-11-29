use anyhow::{Result, anyhow};
use base64::prelude::*;
use clap::Parser;
use miden_client::{
    ClientError,
    account::{Account, AccountId},
    address::{Address, AddressId, NetworkId},
    builder::ClientBuilder,
    keystore::FilesystemKeyStore,
    note::{Note, NoteFile, NoteId, NoteScript},
    rpc::{Endpoint, GrpcClient},
    utils::Deserializable,
    vm::{Package, PackageExport, ProcedureExport},
};
use miden_client_sqlite_store::ClientBuilderSqliteExt;
// use miden_standards::account::access::{Authority, Ownable2Step, RoleBasedAccessControl};
// use miden_standards::account::auth::{
//     AuthGuardedMultisig, AuthMultisig, AuthMultisigSmart, AuthNetworkAccount, AuthSingleSig, NoAuth,
// };
// use miden_standards::account::faucets::FungibleFaucet;
// use miden_standards::account::wallets::BasicWallet;
// use miden_standards::note::{
//     BurnNote, MintNote, P2idNote, P2ideNote, PswapNote, StandardNote, SwapNote, TxFeeNote,
// };
use miden_standards::note::StandardNote;
use serde_json::{Value, json};
use standard_components::classify;
use std::fmt;
use std::fs;
use std::process::ExitCode;
use std::sync::Arc;

#[derive(Parser, Debug)]
#[command(version, about)]
struct Args {
    #[arg(long, default_value = "mtst")]
    network_id: String,

    #[arg(long)]
    resource_id: String,

    #[arg(long)]
    resource_path: Option<String>,

    #[arg(long)]
    masp_path: String,
}

// --- Errors ---

/// A request that can never verify: the resource doesn't exist or can't be
/// imported, the ID doesn't name one, or the package or resource can't be
/// read. It exits with `REJECTED_EXIT_CODE`, so api-compile can tell it apart
/// from a failure that may go away on a retry (an RPC timeout, a node hiccup,
/// a store error), which exits with 1.
#[derive(Debug)]
struct Rejected(String);

impl fmt::Display for Rejected {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for Rejected {}

const REJECTED_EXIT_CODE: u8 = 2;

macro_rules! rejected {
    ($($arg:tt)*) => {
        return Err(Rejected(format!($($arg)*)).into())
    };
}

/// Marks an error the request's own inputs caused.
fn rejected(error: impl fmt::Display) -> anyhow::Error {
    Rejected(error.to_string()).into()
}

/// Classifies the client errors that say the resource can never be imported.
fn import_error(error: ClientError) -> anyhow::Error {
    match &error {
        ClientError::AccountNotFoundOnChain(_)
        | ClientError::AccountIsPrivate(_)
        | ClientError::NoteNotFoundOnChain(_) => rejected(error),
        // The node answers an unknown note ID with no notes rather than an
        // error, and the client reports that, and a private note, only by
        // message. Only one note is ever requested, so an empty answer means
        // it's missing.
        ClientError::NoteImportError(message)
            if message == "No notes fetched from node"
                || message == "Incomplete imported note is private" =>
        {
            rejected(error)
        }
        _ => error.into(),
    }
}

// --- Resource parsing ---

enum Resource {
    Account {
        network_id: Option<NetworkId>,
        account_id: AccountId,
    },
    Note(NoteId),
}

fn parse_resource_id(resource_id: &str) -> Result<Resource> {
    if let Ok((account_id, network_id)) = AccountId::parse(resource_id) {
        return Ok(Resource::Account {
            network_id,
            account_id,
        });
    }
    if let Ok((network_id, address)) = Address::decode(resource_id) {
        let AddressId::AccountId(account_id) = address.id() else {
            rejected!("address '{}' does not contain an account ID", resource_id);
        };
        return Ok(Resource::Account {
            network_id: Some(network_id),
            account_id,
        });
    }
    if let Ok(note_id) = NoteId::try_from_hex(resource_id) {
        return Ok(Resource::Note(note_id));
    }
    rejected!(
        "'{}' is not a valid account address, account ID, or note ID",
        resource_id
    )
}

/// The attributes that make an exported procedure part of an account's code:
/// the protocol's rule (`AccountComponentCode::exports`).
const ACCOUNT_PROCEDURE_ATTRIBUTES: &[&str] = &["account_procedure", "auth_script"];

/// The attribute that marks a note script's entry procedure
/// (`NoteScript::from_package`).
const NOTE_SCRIPT_ATTRIBUTES: &[&str] = &["note_script"];

/// The procedures `package` exports with one of `attributes`. The attribute
/// decides, not the signature: a procedure the source declares without one
/// (`pub proc receive`) is exported with none, and is as much part of the
/// account's code or a note's entry as one that declares its types.
fn marked_procedures<'a>(package: &'a Package, attributes: &[&str]) -> Vec<&'a ProcedureExport> {
    package
        .manifest
        .exports()
        .filter_map(|export| match export {
            PackageExport::Procedure(procedure) => Some(procedure),
            _ => None,
        })
        .filter(|procedure| {
            attributes
                .iter()
                .any(|attribute| procedure.attributes.has(attribute))
        })
        .collect()
}

fn verify_account_component(account: Account, package: Package) -> Result<Value> {
    // Classified by the list `miden-import` names standard components from
    // (see `standard_components`), so an account the web-viewer shows as made
    // of standard components alone is one no package verifies. Upstream's
    // `AccountInterface::from_account` also asserts exactly one auth component
    // and panics otherwise, which the caller's own bytes could trigger (a 502).
    let classification = classify(account.code().procedures());
    let mut components: Vec<_> = classification
        .standard
        .iter()
        .map(|component| component.name.to_string())
        .collect();
    // Procedures no standard component claims, a custom auth procedure
    // included: code a package can account for.
    let has_custom_code = !classification.custom.is_empty();

    if has_custom_code {
        if package.manifest.num_exports() == 0 {
            rejected!("Package has no exports");
        }
        // Anything else a package exports is not part of the account's code,
        // so matching against it could never verify.
        let procedures = marked_procedures(&package, ACCOUNT_PROCEDURE_ATTRIBUTES);
        // `all` holds vacuously on an empty iterator, so a package that
        // exports no account procedures at all — a transaction script, say
        // — would otherwise report as verified against any account.
        let verified = !procedures.is_empty()
            && procedures
                .iter()
                .all(|procedure| account.code().has_procedure(procedure.digest));
        if verified {
            components.push(format!("Custom({})", package.dependency_commitment()));
        }
    }

    let code = account.code().commitment().to_hex();
    Ok(json!({ "type": "account", "code": code, "components": components }))
}

fn verify_note_script(note_script: &NoteScript, package: Package) -> Result<Value> {
    let script = if let Some(standard_note) = StandardNote::from_script(note_script) {
        standard_note.name().to_string()
    } else {
        // A package's note scripts are its procedures marked `@note_script`:
        // one in a note project, several in a library of notes.
        let root = note_script.root().into();
        let verified = marked_procedures(&package, NOTE_SCRIPT_ATTRIBUTES)
            .iter()
            .any(|procedure| procedure.digest == root);
        if verified {
            format!("Custom({})", package.dependency_commitment())
        } else {
            String::new()
        }
    };
    let code = note_script.root().to_hex();
    Ok(json!({ "type": "note", "code": code, "script": script }))
}

#[tokio::main]
async fn main() -> ExitCode {
    match run().await {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            // The same output as returning the error from `main`.
            eprintln!("Error: {error:?}");
            if error.is::<Rejected>() {
                ExitCode::from(REJECTED_EXIT_CODE)
            } else {
                ExitCode::FAILURE
            }
        }
    }
}

async fn run() -> Result<()> {
    /*println!("standard notes script roots");
    println!();
    println!("P2ID: {}", P2idNote::script_root());
    println!("P2IDE: {}", P2ideNote::script_root());
    println!("SWAP: {}", SwapNote::script_root());
    println!("PSWAP: {}", PswapNote::script_root());
    println!("MINT: {}", MintNote::script_root());
    println!("BURN: {}", BurnNote::script_root());
    println!("TX_FEE: {}", TxFeeNote::script_root());
    println!();
    println!("standard account components");
    let components = vec![
        ("BasicWallet", BasicWallet::code()),
        ("FungibleFaucet", FungibleFaucet::code()),
        ("Authority", Authority::code()),
        ("Ownable2Step", Ownable2Step::code()),
        ("RoleBasedAccessControl", RoleBasedAccessControl::code()),
        ("AuthSingleSig", AuthSingleSig::code()),
        ("AuthMultisig", AuthMultisig::code()),
        ("AuthMultisigSmart", AuthMultisigSmart::code()),
        ("AuthGuardedMultisig", AuthGuardedMultisig::code()),
        ("AuthNoAuth", NoAuth::code()),
        ("AuthNetworkAccount", AuthNetworkAccount::code()),
    ];
    for (name, code) in components {
        println!();
        println!("{} {}", name, code.as_package().digest().to_hex());
        for export in code.exports() {
            println!(
                "{} {}",
                export.path,
                code.get_procedure_root_by_path(&export.path)
                    .unwrap()
                    .mast_root()
                    .to_hex()
            );
        }
    }*/
    let args = Args::parse();
    let args_network_id = NetworkId::new(&args.network_id)
        .map_err(|error| rejected(format!("invalid network ID: {error}")))?;
    // Initialize client
    let endpoint = match args_network_id.as_str() {
        "mtst" => Endpoint::testnet(),
        "mdev" => Endpoint::devnet(),
        "mm" => Endpoint::mainnet(),
        "mlcl" => Endpoint::localhost(),
        other => {
            rejected!("unsupported network ID `{other}`; expected `mtst`, `mdev`, `mm` or `mlcl`")
        }
    };
    let timeout_ms = 10_000;
    let rpc_client = Arc::new(GrpcClient::new(&endpoint, timeout_ms));

    // Each network gets its own store and keystore. The client pins the
    // genesis commitment of the first node it syncs with and sends it with
    // every later request, so a store shared between networks gets every
    // request to the other network rejected.
    let network_dir = std::path::PathBuf::from(args_network_id.as_str());

    // Initialize keystore
    let keystore_path = network_dir.join("keystore");
    let keystore = Arc::new(FilesystemKeyStore::new(keystore_path)?);

    let store_path = network_dir.join("store.sqlite3");

    // Building the client creates the store on a network's first run, and two
    // runs creating it at once fail ("database is locked", "table settings
    // already exists"). Runs take turns on this lock while they build; past
    // that, the store handles concurrent runs itself. `miden-import` takes the
    // same lock: both tools share the network's store.
    let store_lock = fs::File::create(network_dir.join("store.lock"))?;
    store_lock.lock()?;
    let mut client = ClientBuilder::new()
        .rpc(rpc_client)
        .sqlite_store(store_path)
        .authenticator(keystore.clone())
        .build()
        .await?;
    drop(store_lock);

    let package_bytes = fs::read(&args.masp_path)?;
    let package = Package::read_from_bytes(&package_bytes)
        .map_err(|error| rejected(format!("invalid package: {error}")))?;

    let output = match parse_resource_id(&args.resource_id)? {
        Resource::Account {
            network_id: network_id_opt,
            account_id,
        } => {
            if let Some(network_id) = network_id_opt
                && network_id != args_network_id
            {
                rejected!(
                    "network ID of resource ({}) does not match provided network ID ({})",
                    network_id.as_str(),
                    args_network_id.as_str()
                );
            }

            let account = if let Some(resource_path) = args.resource_path {
                let resource = fs::read_to_string(&resource_path)?;
                let resource_bytes = BASE64_STANDARD.decode(resource).map_err(rejected)?;
                let account = Account::read_from_bytes(&resource_bytes).map_err(rejected)?;
                // The bytes are the caller's: they must be the account the
                // request names, or the answer is about another one.
                if account.id() != account_id {
                    rejected!("resource is not account '{}'", args.resource_id);
                }
                account
            } else {
                client
                    .import_account_by_id(account_id)
                    .await
                    .map_err(import_error)?;
                client
                    .get_account(account_id)
                    .await?
                    .ok_or_else(|| anyhow!("account '{}' not found", args.resource_id))?
            };

            verify_account_component(account, package)?
        }
        Resource::Note(note_id) => {
            let note_script = if let Some(resource_path) = args.resource_path {
                let resource = fs::read_to_string(&resource_path)?;
                let resource_bytes = BASE64_STANDARD.decode(resource).map_err(rejected)?;
                let note = Note::read_from_bytes(&resource_bytes).map_err(rejected)?;
                if note.id() != note_id {
                    rejected!("resource is not note '{}'", args.resource_id);
                }
                note.script().clone()
            } else {
                client
                    .import_notes(&[NoteFile::NoteId(note_id)])
                    .await
                    .map_err(import_error)?;
                let note_record = client
                    .get_input_note(note_id)
                    .await?
                    .ok_or_else(|| anyhow!("note '{}' not found", args.resource_id))?;
                note_record.details().script().clone()
            };

            verify_note_script(&note_script, package)?
        }
    };

    println!("{}", output);
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use miden_assembly::{
        Assembler, ProjectTargetSelector,
        debuginfo::{DefaultSourceManager, SourceManager},
    };
    use miden_core_lib::CoreLibrary;
    use miden_package_registry::{InMemoryPackageRegistry, PackageCache};
    use miden_protocol::account::component::AccountComponentMetadata;
    use miden_protocol::account::{AccountBuilder, AccountComponent, AccountComponentCode};
    use miden_protocol::{ProtocolLib, transaction::TransactionKernel};
    use miden_standards::StandardsLib;
    use miden_standards::account::auth::NoAuth;

    use super::*;

    /// The dev package of the project `name` in `tests/projects`.
    fn package(name: &str) -> Package {
        let mut registry = InMemoryPackageRegistry::default();
        for package in [
            CoreLibrary::default().package(),
            ProtocolLib::default().package(),
            TransactionKernel::package(),
            StandardsLib::default().package(),
        ] {
            registry.cache_package(package).unwrap();
        }
        let manifest = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/projects")
            .join(name)
            .join("miden-project.toml");
        let source_manager: Arc<dyn SourceManager> = Arc::new(DefaultSourceManager::default());
        let package = Assembler::new(source_manager)
            .for_project_at_path(manifest, &mut registry)
            .and_then(|mut assembler| assembler.assemble(ProjectTargetSelector::Library, "dev"))
            .unwrap_or_else(|report| panic!("{report:?}"));
        Arc::unwrap_or_clone(package)
    }

    /// An account made of `package`'s component and the standard `NoAuth`.
    fn account(package: &Package) -> Account {
        let component = |code: AccountComponentCode, name: &str| {
            AccountComponent::new(code, vec![], AccountComponentMetadata::new(name)).unwrap()
        };
        AccountBuilder::new([7; 32])
            .with_component(component(NoAuth::code().clone(), "no-auth"))
            .with_component(component(package.clone().into(), "custom"))
            .build()
            .unwrap()
    }

    fn custom(package: &Package) -> String {
        format!("Custom({})", package.dependency_commitment())
    }

    #[test]
    fn account_procedures_are_the_marked_exports_whatever_their_signature() {
        let package = package("untyped-account");
        let paths: Vec<_> = marked_procedures(&package, ACCOUNT_PROCEDURE_ATTRIBUTES)
            .iter()
            .map(|procedure| procedure.path.to_string())
            .collect();
        assert_eq!(
            paths,
            ["::untyped_account::add_one", "::untyped_account::add_two"]
        );
    }

    #[test]
    fn an_account_verifies_against_a_component_with_unsigned_procedures() {
        let package = package("untyped-account");
        let output = verify_account_component(account(&package), package.clone()).unwrap();
        assert_eq!(
            output["components"],
            json!(["AuthNoAuth", custom(&package)])
        );
    }

    #[test]
    fn an_account_does_not_verify_against_a_component_it_lacks() {
        let account = account(&package("untyped-account"));
        let output = verify_account_component(account, package("other-account")).unwrap();
        assert_eq!(output["components"], json!(["AuthNoAuth"]));
    }

    #[test]
    fn a_note_verifies_against_an_unsigned_note_script() {
        let package = package("untyped-note");
        let note_script = NoteScript::from_package(&package).unwrap();
        let output = verify_note_script(&note_script, package.clone()).unwrap();
        assert_eq!(output["script"], custom(&package));
    }

    #[test]
    fn a_note_does_not_verify_against_another_note_script() {
        let note_script = NoteScript::from_package(&package("untyped-note")).unwrap();
        let output = verify_note_script(&note_script, package("other-account")).unwrap();
        assert_eq!(output["script"], "");
    }
}
