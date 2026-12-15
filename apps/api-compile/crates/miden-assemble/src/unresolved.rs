//! Which procedures a package invokes without anyone holding their code.
//!
//! An external node in a package's MAST is a digest with no body. Most are
//! legitimate: a path dependency links dynamically by default, and a
//! re-exported procedure is one too. Each has to resolve, though, to a body in
//! the project (its own code or a source path dependency's) or in a built-in
//! package. Only the assembler's registry holds all of these, so the check is
//! here (docs/adr/0015-a-verified-project-holds-its-code.md).

use miden_core::mast::{MastForest, MastNode, MastNodeExt, MastNodeId};
use miden_mast_package::{Package, PackageExport, Word};
use std::collections::{BTreeSet, HashMap, HashSet};

/// A package's forest, which holds the code of its procedures, and whether the
/// package is a built-in one.
struct Holder<'a> {
    forest: &'a MastForest,
    built_in: bool,
}

/// The digests, sorted and unique, that the procedures `package` exports
/// reach and whose body is in neither `package` nor `artifacts`, the packages
/// it was assembled against. The commitments in `built_in` tell which of those
/// aren't the project's: their code is taken as it is, and not walked.
///
/// A syscall's callee is walked like any other: the assembler checks only its
/// digest, against a kernel that can be the project's own. The callee of a
/// `dynexec` or `dyncall` is chosen at run time and is no part of the MAST.
pub fn unresolved<'a>(
    package: &'a Package,
    artifacts: impl IntoIterator<Item = &'a Package>,
    built_in: &BTreeSet<Word>,
) -> Vec<Word> {
    let mut holders = vec![Holder {
        forest: package.mast_forest(),
        built_in: false,
    }];
    holders.extend(artifacts.into_iter().map(|artifact| Holder {
        forest: artifact.mast_forest(),
        built_in: built_in.contains(&artifact.dependency_commitment()),
    }));
    let bodies = bodies(&holders);

    let mut missing = BTreeSet::new();
    let mut pending: Vec<(usize, MastNodeId)> = Vec::new();
    for export in package.manifest.exports() {
        let PackageExport::Procedure(procedure) = export else {
            continue;
        };
        let node = procedure
            .node
            .or_else(|| package.mast_forest().find_procedure_root(procedure.digest));
        match node {
            Some(node) => pending.push((0, node)),
            None => {
                missing.insert(procedure.digest);
            }
        }
    }

    // A worklist, not recursion: the project is untrusted and its code can
    // nest deeply.
    let mut seen = HashSet::new();
    while let Some((holder, id)) = pending.pop() {
        if !seen.insert((holder, id)) {
            continue;
        }
        let node = &holders[holder].forest[id];
        if let MastNode::External(_) = node {
            let digest = node.digest();
            match bodies.get(&digest) {
                Some(&(holder, _)) if holders[holder].built_in => {}
                Some(&body) => pending.push(body),
                None => {
                    missing.insert(digest);
                }
            }
        } else {
            node.for_each_child(|child| pending.push((holder, child)));
        }
    }
    missing.into_iter().collect()
}

/// The body of each procedure in `holders`, by digest. A procedure root that is
/// itself external, as a re-export is, has none. A built-in package's comes
/// first when several hold the same one.
fn bodies(holders: &[Holder]) -> HashMap<Word, (usize, MastNodeId)> {
    let mut bodies = HashMap::new();
    for built_in in [true, false] {
        for (index, holder) in holders.iter().enumerate() {
            if holder.built_in != built_in {
                continue;
            }
            for &root in holder.forest.procedure_roots() {
                let node = &holder.forest[root];
                if !node.is_external() {
                    bodies.entry(node.digest()).or_insert((index, root));
                }
            }
        }
    }
    bodies
}
