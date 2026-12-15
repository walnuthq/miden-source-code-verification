//! Runs the binary on the projects in `tests/projects`: a counter account
//! component, a note and a transaction script that call it, an account
//! component that makes a foreign procedure invocation, and a workspace whose
//! member re-exports the standard wallet's procedures. Also on the projects in
//! `apps/api-compile/examples`, for what they leave unresolved.

use miden_mast_package::{Package, PackageExport};
use miden_serde_utils::Deserializable;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};

const PROJECTS: [&str; 5] = [
    "counter-account",
    "increment-note",
    "increment-script",
    "fpi-account",
    "wallets/basic",
];

/// A fresh copy of `tests/projects`, as `<dir>/projects`, in its own
/// directory: the tests run in parallel and some change the copy.
struct Copy {
    dir: PathBuf,
}

impl Copy {
    fn new() -> Self {
        Self::of(&Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/projects"))
    }

    /// A copy of another directory of projects, as `<dir>/projects` too.
    fn of(from: &Path) -> Self {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let dir = std::env::temp_dir().join(format!(
            "miden-assemble-test-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        copy_dir(from, &dir.join("projects"));
        Self { dir }
    }

    fn root(&self) -> PathBuf {
        self.dir.join("projects")
    }

    /// Writes `contents` to `file`, relative to the project directory.
    fn write(&self, file: &str, contents: &str) {
        let path = self.root().join(file);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, contents).unwrap();
    }

    /// Replaces `from` with `to` in `file`, relative to the project
    /// directory.
    fn edit(&self, file: &str, from: &str, to: &str) {
        let path = self.root().join(file);
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains(from), "{from} is not in {file}");
        std::fs::write(&path, text.replacen(from, to, 1)).unwrap();
    }

    /// Assembles `entrypoint`, returning the tool's output and the package it
    /// wrote, if any. The tool runs from the copy's directory, above the
    /// project root, so a source read by its name in the project would not be
    /// found.
    fn assemble(&self, entrypoint: &str) -> (Value, Option<Vec<u8>>) {
        let out = self.dir.join(format!("{entrypoint}.masp"));
        let _ = std::fs::remove_file(&out);
        let output = Command::new(env!("CARGO_BIN_EXE_miden-assemble"))
            .arg(self.root())
            .arg(entrypoint)
            .arg(&out)
            .current_dir(&self.dir)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let json = serde_json::from_slice(&output.stdout).unwrap();
        (json, std::fs::read(&out).ok())
    }
}

impl Drop for Copy {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn copy_dir(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for entry in std::fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        let target = to.join(entry.file_name());
        if entry.file_type().unwrap().is_dir() {
            copy_dir(&entry.path(), &target);
        } else {
            std::fs::copy(entry.path(), target).unwrap();
        }
    }
}

fn commitment(bytes: &[u8]) -> String {
    Package::read_from_bytes(bytes)
        .unwrap()
        .dependency_commitment()
        .to_hex()
}

#[test]
fn builds_every_project() {
    let copy = Copy::new();
    for project in PROJECTS {
        let (output, package) = copy.assemble(project);
        assert_eq!(output["built"], true, "{project}: {output}");
        assert_eq!(output["diagnostics"], json!([]), "{project}");
        assert_eq!(output["rendered"], "", "{project}");
        let built_with = output["builtWith"].as_str().unwrap();
        assert!(
            built_with.starts_with("miden-assembly 0.36."),
            "{built_with}"
        );
        assert!(
            built_with.contains(", miden-protocol 0.19."),
            "{built_with}"
        );
        let package = Package::read_from_bytes(&package.unwrap()).unwrap();
        // The dev profile keeps the debug info.
        assert!(
            package
                .sections
                .iter()
                .any(|section| section.id.as_str() == "debug_info"),
            "{project}"
        );
    }
}

#[test]
fn builds_are_reproducible() {
    let copy = Copy::new();
    let (_, first) = copy.assemble("increment-note");
    let (_, second) = copy.assemble("increment-note");
    assert_eq!(first.unwrap(), second.unwrap());
}

#[test]
fn the_package_does_not_depend_on_the_directory() {
    let (one, other) = (Copy::new(), Copy::new());
    for project in PROJECTS {
        let (_, first) = one.assemble(project);
        let (_, second) = other.assemble(project);
        let (first, second) = (first.unwrap(), second.unwrap());
        assert_eq!(commitment(&first), commitment(&second), "{project}");
        // The debug info names the sources relative to the project root, so
        // the bytes are the same too.
        assert!(first == second, "{project}: the packages differ");
    }
}

/// Assembles `entrypoint` and checks that its debug info names `source` by
/// its path in the project, and nothing under the project root by its full
/// path.
fn assert_source_named_in_the_project(copy: &Copy, entrypoint: &str, source: &str) {
    let (output, package) = copy.assemble(entrypoint);
    assert_eq!(output["built"], true, "{output}");
    let package = Package::read_from_bytes(&package.unwrap()).unwrap();
    let debug_info = package.debug_info().unwrap().unwrap();
    let paths = debug_info
        .files()
        .iter()
        .map(|file| debug_info.get_string(file.path_idx).unwrap().to_string())
        .collect::<Vec<_>>();
    assert!(paths.contains(&source.to_string()), "{paths:?}");
    let root = copy.root();
    let root = root.to_string_lossy();
    assert!(
        debug_info
            .strings()
            .iter()
            .all(|string| !string.contains(root.as_ref())),
        "{paths:?}"
    );
}

#[test]
fn the_debug_info_names_sources_by_their_path_in_the_project() {
    assert_source_named_in_the_project(
        &Copy::new(),
        "increment-note",
        "increment-note/increment_note.masm",
    );
}

#[test]
fn a_project_that_trims_paths_keeps_the_names() {
    // The assembler would trim relative to the entrypoint's directory, naming
    // the source `increment_note.masm` (see `sources`).
    let copy = Copy::new();
    copy.edit(
        "increment-note/miden-project.toml",
        "[dependencies]",
        "[profile.dev]\ntrim-paths = true\n\n[dependencies]",
    );
    assert_source_named_in_the_project(
        &copy,
        "increment-note",
        "increment-note/increment_note.masm",
    );
}

#[test]
fn a_module_file_is_named_by_its_path_in_the_project() {
    let copy = Copy::new();
    copy.write(
        "modules/miden-project.toml",
        "[package]\nname = \"modules\"\nversion = \"0.1.0\"\n\n\
         [lib]\nnamespace = \"modules\"\npath = \"modules.masm\"\n",
    );
    copy.write(
        "modules/modules.masm",
        "pub mod helpers\n\npub proc entry\n    exec.helpers::one\nend\n",
    );
    copy.write(
        "modules/helpers/mod.masm",
        "pub proc one\n    push.1 drop\nend\n",
    );

    assert_source_named_in_the_project(&copy, "modules", "modules/helpers/mod.masm");

    // An error in the module file is reported with its span in that file.
    copy.edit("modules/helpers/mod.masm", "drop", "dorp");
    let (output, package) = copy.assemble("modules");
    assert_eq!(output["built"], false, "{output}");
    assert!(package.is_none());
    let diagnostic = &output["diagnostics"][0];
    assert_eq!(diagnostic["file"], "modules/helpers/mod.masm", "{output}");
    assert_eq!(diagnostic["line"], 2, "{output}");
    let rendered = output["rendered"].as_str().unwrap();
    assert!(
        rendered.contains("[modules/helpers/mod.masm:2:12]") && rendered.contains("push.1 dorp"),
        "{rendered}"
    );
    assert!(
        !rendered.contains(copy.root().to_string_lossy().as_ref()),
        "{rendered}"
    );
}

#[test]
fn a_bad_instruction_is_one_error_with_its_span() {
    let copy = Copy::new();
    copy.edit(
        "counter-account/counter_account.masm",
        "movup.4 add",
        "movup.4 addd",
    );
    let (output, package) = copy.assemble("increment-note");
    assert_eq!(output["built"], false);
    assert!(package.is_none());
    assert_eq!(
        output["diagnostics"],
        json!([{
            "severity": "error",
            "message": "invalid syntax: invalid instruction `addd` or malformed operands",
            "file": "counter-account/counter_account.masm",
            "line": 25,
            "column": 13,
            "length": 4,
            "label": "invalid instruction `addd` or malformed operands",
        }])
    );
    // The rendered report names files relative to the project root.
    let rendered = output["rendered"].as_str().unwrap();
    assert!(
        rendered.contains("[counter-account/counter_account.masm:25:13]"),
        "{rendered}"
    );
    assert!(
        !rendered.contains(copy.root().to_str().unwrap()),
        "{rendered}"
    );
}

#[test]
fn a_warning_is_returned_with_its_span_and_the_package_is_written() {
    let copy = Copy::new();
    copy.edit(
        "counter-account/counter_account.masm",
        "use miden::core::sys\n",
        "use miden::core::sys\nuse miden::core::word\n",
    );
    let (output, package) = copy.assemble("counter-account");
    assert_eq!(output["built"], true);
    assert!(package.is_some());
    assert_eq!(
        output["diagnostics"],
        json!([{
            "severity": "warning",
            "message": "unused import",
            "file": "counter-account/counter_account.masm",
            "line": 4,
            "column": 18,
            "length": 4,
            "help": "this import is never used and can be safely removed",
        }])
    );
    let rendered = output["rendered"].as_str().unwrap();
    assert!(rendered.contains("unused import"), "{rendered}");
    assert!(
        rendered.contains("counter-account/counter_account.masm"),
        "{rendered}"
    );
    assert!(
        !rendered.contains(copy.root().to_str().unwrap()),
        "{rendered}"
    );
}

#[test]
fn a_dependency_path_that_leaves_the_project_is_refused() {
    let copy = Copy::new();
    std::fs::create_dir_all(copy.dir.join("outside")).unwrap();
    copy.edit(
        "increment-note/miden-project.toml",
        "\"../counter-account\"",
        "\"../../outside\"",
    );
    let (output, package) = copy.assemble("increment-note");
    assert_eq!(output["built"], false);
    assert!(package.is_none());
    assert_eq!(
        output["diagnostics"],
        json!([{
            "severity": "error",
            "message": "the path '../../outside' leaves the project root",
            "file": "increment-note/miden-project.toml",
        }])
    );
}

#[test]
fn a_missing_manifest_is_named() {
    let copy = Copy::new();
    let (output, _) = copy.assemble("nowhere");
    assert_eq!(output["built"], false);
    assert_eq!(
        output["diagnostics"],
        json!([{ "severity": "error", "message": "there is no nowhere/miden-project.toml" }])
    );
}

#[test]
fn an_entrypoint_outside_the_project_is_a_tool_failure() {
    let copy = Copy::new();
    let status = Command::new(env!("CARGO_BIN_EXE_miden-assemble"))
        .arg(copy.root())
        .arg("../projects/counter-account")
        .arg(copy.dir.join("out.masp"))
        .status()
        .unwrap();
    assert!(!status.success());
}

/// A made-up MAST root: no procedure anywhere has it.
const NOWHERE: &str = "0x0102030405060708091011121314151617181920212223242526272829303132";

/// Writes a library named `name`, whose module is `source`, into the copy.
/// `lib` and `dependencies` are lines for those tables of its manifest.
fn library(copy: &Copy, name: &str, lib: &str, dependencies: &str, source: &str) {
    copy.write(
        &format!("{name}/miden-project.toml"),
        &format!(
            "[package]\nname = \"{name}\"\nversion = \"0.1.0\"\n\n\
             [lib]\npath = \"{name}.masm\"\n{lib}\n\n[dependencies]\n{dependencies}\n"
        ),
    );
    copy.write(&format!("{name}/{name}.masm"), source);
}

/// What the project at `entrypoint`, which must build, leaves unresolved.
fn unresolved(copy: &Copy, entrypoint: &str) -> Value {
    let (output, _) = copy.assemble(entrypoint);
    assert_eq!(output["built"], true, "{entrypoint}: {output}");
    output["unresolved"].clone()
}

/// The digest of the one procedure the project at `entrypoint` exports.
fn exported_digest(copy: &Copy, entrypoint: &str) -> String {
    let (output, package) = copy.assemble(entrypoint);
    assert_eq!(output["built"], true, "{entrypoint}: {output}");
    let package = Package::read_from_bytes(&package.unwrap()).unwrap();
    let digests = package
        .manifest
        .exports()
        .filter_map(|export| match export {
            PackageExport::Procedure(procedure) => Some(procedure.digest.to_hex()),
            _ => None,
        })
        .collect::<Vec<_>>();
    assert_eq!(digests.len(), 1, "{digests:?}");
    digests[0].clone()
}

#[test]
fn the_projects_hold_their_code() {
    let copy = Copy::new();
    for project in PROJECTS {
        assert_eq!(unresolved(&copy, project), json!([]), "{project}");
    }
}

#[test]
fn the_examples_hold_their_code() {
    let examples = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../examples");
    let copy = Copy::of(&examples);
    let mut count = 0;
    for entry in std::fs::read_dir(&examples).unwrap() {
        let entry = entry.unwrap();
        if entry.path().join("miden-project.toml").is_file() {
            let project = entry.file_name().into_string().unwrap();
            assert_eq!(unresolved(&copy, &project), json!([]), "{project}");
            count += 1;
        }
    }
    assert!(count > 0, "no example was found");
}

#[test]
fn a_root_nothing_holds_is_unresolved_wherever_it_is_invoked() {
    for (case, source) in [
        (
            "a procedure's whole body",
            format!("pub proc entry\n    exec.{NOWHERE}\nend\n"),
        ),
        (
            "the middle of a body",
            format!("pub proc entry\n    push.1 drop\n    exec.{NOWHERE}\n    push.2 drop\nend\n"),
        ),
        (
            "a branch, by call",
            format!(
                "pub proc entry\n    push.1\n    if.true\n        call.{NOWHERE}\n    \
                 else\n        push.2 drop\n    end\nend\n"
            ),
        ),
        (
            "a private helper",
            format!(
                "proc helper\n    push.1 drop\n    exec.{NOWHERE}\nend\n\n\
                 pub proc entry\n    push.2 drop\n    exec.helper\nend\n"
            ),
        ),
    ] {
        let copy = Copy::new();
        library(&copy, "rooted", "namespace = \"rooted\"", "", &source);
        assert_eq!(unresolved(&copy, "rooted"), json!([NOWHERE]), "{case}");
    }
}

#[test]
fn a_root_nothing_holds_is_unresolved_in_a_path_dependency() {
    for body in [
        format!("exec.{NOWHERE}"),
        format!("push.1 drop exec.{NOWHERE}"),
    ] {
        for linkage in ["dynamic", "static"] {
            let copy = Copy::new();
            library(
                &copy,
                "dep",
                "namespace = \"dep\"",
                "",
                &format!("pub proc inner\n    {body}\nend\n"),
            );
            library(
                &copy,
                "app",
                "namespace = \"app\"",
                &format!("dep = {{ path = \"../dep\", linkage = \"{linkage}\" }}"),
                "use dep\n\npub proc entry\n    push.2 drop\n    exec.dep::inner\nend\n",
            );
            assert_eq!(
                unresolved(&copy, "app"),
                json!([NOWHERE]),
                "{body}, {linkage}"
            );
        }
    }
}

#[test]
fn a_root_a_path_dependency_holds_is_resolved() {
    let copy = Copy::new();
    library(
        &copy,
        "dep",
        "namespace = \"dep\"",
        "",
        "pub proc inner\n    push.7 drop\nend\n",
    );
    let root = exported_digest(&copy, "dep");
    let source = format!("pub proc entry\n    push.2 drop\n    exec.{root}\nend\n");
    library(
        &copy,
        "app",
        "namespace = \"app\"",
        "dep = { path = \"../dep\" }",
        &source,
    );
    assert_eq!(unresolved(&copy, "app"), json!([]));

    // Without the dependency, nothing holds it.
    library(&copy, "app", "namespace = \"app\"", "", &source);
    assert_eq!(unresolved(&copy, "app"), json!([root]));
}

#[test]
fn a_dependency_named_as_a_built_in_package_is_walked() {
    let copy = Copy::new();
    library(
        &copy,
        "miden-core",
        "namespace = \"dep\"",
        "",
        &format!("pub proc inner\n    push.1 drop\n    exec.{NOWHERE}\nend\n"),
    );
    library(
        &copy,
        "app",
        "namespace = \"app\"",
        "miden-core = { path = \"../miden-core\" }",
        "use dep\n\npub proc entry\n    push.2 drop\n    exec.dep::inner\nend\n",
    );
    assert_eq!(unresolved(&copy, "app"), json!([NOWHERE]));
}

#[test]
fn a_syscall_to_the_built_in_kernel_is_resolved() {
    let copy = Copy::new();
    library(
        &copy,
        "app",
        "namespace = \"app\"",
        "miden-protocol = \"*\"",
        "pub proc entry\n    syscall.exec_kernel_proc\nend\n",
    );
    assert_eq!(unresolved(&copy, "app"), json!([]));
}

#[test]
fn a_syscall_to_the_projects_own_kernel_is_walked() {
    for (body, expected) in [
        ("push.7 drop".to_string(), json!([])),
        (format!("push.7 drop exec.{NOWHERE}"), json!([NOWHERE])),
    ] {
        let copy = Copy::new();
        library(
            &copy,
            "kernel",
            "kind = \"kernel\"",
            "",
            &format!("pub proc service\n    {body}\nend\n"),
        );
        library(
            &copy,
            "app",
            "namespace = \"app\"",
            "kernel = { path = \"../kernel\" }",
            "pub proc entry\n    syscall.service\nend\n",
        );
        assert_eq!(unresolved(&copy, "app"), expected, "{body}");
    }
}
