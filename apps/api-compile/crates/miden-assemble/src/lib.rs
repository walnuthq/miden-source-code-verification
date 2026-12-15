//! The assembly itself, shared by the binary and by `generate-fixtures`, which
//! deploys the packages it builds.

use miden_assembly::diagnostics::Report;
use miden_assembly::{Assembler, ProjectTargetSelector, debuginfo::SourceManager};
use miden_core_lib::CoreLibrary;
use miden_mast_package::{Package, Word};
use miden_package_registry::{InMemoryPackageRegistry, PackageCache};
use miden_protocol::{ProtocolLib, transaction::TransactionKernel};
use miden_standards::StandardsLib;
use std::collections::BTreeSet;
use std::path::Path;
use std::sync::Arc;

mod sources;
mod unresolved;

/// The profile every build uses: the dev one keeps the debug info, and shares
/// its procedure roots and commitment with a release build.
const PROFILE: &str = "dev";

/// What an assembly yields.
pub struct Build {
    pub package: Arc<Package>,
    /// The procedures the package invokes by MAST root whose code is neither
    /// in the project nor in a built-in package: empty for a project that
    /// holds its code.
    pub unresolved: Vec<Word>,
}

/// One assembly of the project whose manifest is `manifest`, in the project at
/// `root`, which must be canonical, against the core, protocol, transaction
/// kernel and standards packages. Its sources are named relative to `root`.
pub fn build(manifest: &Path, root: &Path, warnings_as_errors: bool) -> Result<Build, Report> {
    let mut registry = InMemoryPackageRegistry::default();
    // The built-in packages, by commitment: a project can give its own
    // dependency any name.
    let mut built_in = BTreeSet::new();
    for package in [
        CoreLibrary::default().package(),
        ProtocolLib::default().package(),
        TransactionKernel::package(),
        StandardsLib::default().package(),
    ] {
        built_in.insert(package.dependency_commitment());
        registry
            .cache_package(package)
            .expect("the four packages are distinct");
    }
    let source_manager: Arc<dyn SourceManager> = Arc::new(sources::ProjectSourceManager::new(root));
    let package = Assembler::new(source_manager)
        .with_warnings_as_errors(warnings_as_errors)
        .for_project_at_path(manifest, &mut registry)?
        .assemble(ProjectTargetSelector::Library, PROFILE)?;
    // The assembler has cached every source dependency it built in `registry`.
    let artifacts = registry.artifacts().values().map(Arc::as_ref);
    let unresolved = unresolved::unresolved(&package, artifacts, &built_in);
    Ok(Build {
        package,
        unresolved,
    })
}
