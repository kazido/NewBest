//! Level folders from the command line (see level_folders.rs):
//!
//! `cargo run --example level_folders -- <app data folder> list|check|on|off|move|put-back`
//!
//! `list` only shows what would move. `check` looks for every clip's file.
//! `put-back` undoes every move and switches level folders off.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use clipdeck_core::level_folders::{file_clips, plan, put_back, set_on};
use clipdeck_core::library::{ClipQuery, Library};
use clipdeck_core::Result;

fn main() -> Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [data, command] = args.as_slice() else {
        eprintln!("usage: level_folders <app data folder> list|check|on|off|move|put-back");
        std::process::exit(2);
    };
    let data = Path::new(data);
    let database = data.join("clipdeck.db");
    assert!(database.is_file(), "no library at {}", database.display());
    let library = Library::open(&database, &data.join("thumbs"))?;
    let root = library.source_dir()?.expect("no clips folder chosen");
    let short = |p: &Path| p.strip_prefix(&root).unwrap_or(p).display().to_string();

    match command.as_str() {
        "list" => {
            let plan = plan(&library, &root)?;
            let mut folders: BTreeMap<PathBuf, usize> = BTreeMap::new();
            for step in &plan.moves {
                println!("{}  ->  {}", short(&step.from), short(&step.to));
                *folders.entry(step.to.parent().unwrap_or(&root).to_path_buf()).or_default() += 1;
                assert!(step.to.starts_with(&root), "outside the clips folder: {}", step.to.display());
            }
            println!("\nclips folder: {}", root.display());
            for (folder, count) in &folders {
                println!("{count:4}  {}", short(folder));
            }
            println!("to move: {}", plan.moves.len());
            println!("left alone, outside the clips folder: {:?}", plan.outside);
            println!("left alone, path too long: {:?}", plan.too_long);
        }
        "check" => {
            let clips = library.list(&ClipQuery::default())?;
            let mut bytes = 0;
            let mut wrong = Vec::new();
            for clip in &clips {
                match std::fs::metadata(&clip.path) {
                    Ok(meta) if meta.len() == clip.size_bytes => bytes += meta.len(),
                    _ => wrong.push(clip.path.clone()),
                }
            }
            println!("clips: {}, bytes: {bytes}, missing or changed: {}", clips.len(), wrong.len());
            wrong.iter().for_each(|p| println!("  {p}"));
        }
        "on" => set_on(&library, true)?,
        "off" => set_on(&library, false)?,
        "move" => {
            let moved = file_clips(&library, &root)?;
            println!("moved: {}", moved.len());
        }
        "put-back" => {
            let back = put_back(&library)?;
            println!("put back: {}", back.restored);
            back.left.iter().for_each(|why| println!("  left: {why}"));
        }
        other => eprintln!("unknown command {other}"),
    }
    Ok(())
}
