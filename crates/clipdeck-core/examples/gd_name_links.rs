//! What linking copies by name would do:
//! `cargo run --example gd_name_links -- <folder with a COPY of clipdeck.db>`
//! It links in that copy and lists the links. No clip file is touched.

use clipdeck_core::gd_import::{save_levels, save_path};
use clipdeck_core::library::Library;

fn main() -> clipdeck_core::Result<()> {
    let folder = std::path::PathBuf::from(std::env::args().nth(1).expect("usage: gd_name_links <folder>"));
    assert!(!folder.ends_with("com.bryson.clipdeck"), "run it on a copy of the library");
    let library = Library::open(&folder.join("clipdeck.db"), &folder.join("thumbs"))?;
    let save = save_path().map(|p| save_levels(&p)).unwrap_or_default();
    let links = library.link_gd_copies_by_name(&save)?;
    println!("{} levels in the save, {} links:", save.len(), links.len());
    links.iter().for_each(|link| println!("  {link}"));
    Ok(())
}
