//! What linking copies by name would do:
//! `cargo run --example gd_name_links -- <folder with a COPY of newbest.db>`
//! It links in that copy and lists the links. No clip file is touched.

use newbest_core::gd_import::{save_levels, save_path};
use newbest_core::library::Library;

fn main() -> newbest_core::Result<()> {
    let folder = std::path::PathBuf::from(std::env::args().nth(1).expect("usage: gd_name_links <folder>"));
    assert!(!folder.ends_with("com.bry400.newbest"), "run it on a copy of the library");
    let library = Library::open(&folder.join("newbest.db"), &folder.join("thumbs"))?;
    let save = save_path().map(|p| save_levels(&p)).unwrap_or_default();
    let links = library.link_gd_copies_by_name(&save)?;
    println!("{} levels in the save, {} links:", save.len(), links.len());
    links.iter().for_each(|link| println!("  {link}"));
    Ok(())
}
