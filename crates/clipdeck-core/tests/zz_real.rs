#[test]
fn real_copy() {
    let d = std::path::PathBuf::from(std::env::var("REAL").unwrap());
    let library = clipdeck_core::library::Library::open(&d.join("clipdeck.db"), &d.join("thumbs")).unwrap();
    let t = std::time::Instant::now();
    let save = clipdeck_core::gd_import::save_levels(&d.join("CCGameManager.dat"));
    println!("save levels {} in {:?}", save.len(), t.elapsed());
    for l in library.gd_overview().unwrap().levels {
        let s = library.gd_level_stats(l.level.level_id, &save).unwrap();
        println!("{} | att {:?} | copies {:?} | maybe {:?}", l.level.name, s.attempts,
            s.copies.iter().map(|c| (&c.name, c.attempts)).collect::<Vec<_>>(),
            s.suggestions.iter().map(|c| (&c.name, c.attempts)).collect::<Vec<_>>());
    }
}
