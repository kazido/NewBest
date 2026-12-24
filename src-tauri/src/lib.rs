//! The Tauri shell: wires the UI to `newbest-core`. Keep logic out of here.

mod commands;
mod dev_restart;
mod gd;
mod hotkey;
mod level_folders;
mod live;
mod obs;
mod startup_log;
mod state;
mod stream_share;
mod toast;
mod tray;

use newbest_core::library::Library;
use newbest_core::old_name;
use tauri::Manager;
use tauri_plugin_autostart::ManagerExt;

/// Passed on the command line when Windows starts the app at login.
const STARTED_AT_LOGIN: &str = "--hidden";

/// `newbest.exe --close-own-obs`: see [`dev_restart::close_own_obs`].
const CLOSE_OWN_OBS: &str = "--close-own-obs";

const IDENTIFIER: &str = "com.bry400.newbest";

/// The library from before the app was renamed comes over on the first start. Test copies never
/// touch the real one.
fn bring_old_library(app: &tauri::AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    if is_test_copy(app) {
        return Ok(());
    }
    let (data, web) = (app.path().app_data_dir()?, app.path().app_local_data_dir()?);
    let folders = old_name::Folders {
        old_data: data.with_file_name(old_name::OLD_IDENTIFIER),
        old_web: web.with_file_name(old_name::OLD_IDENTIFIER),
        new_data: data,
        new_web: web,
    };
    if let Err(problem) = old_name::move_over(&folders) {
        eprintln!("could not bring the library over: {problem}");
        // Starting without it would look like everything was lost.
        // Not at login, when a game may be on screen.
        if !std::env::args().any(|arg| arg == STARTED_AT_LOGIN) && dev_restart::opened_by_hand(app) {
            old_name::tell(&format!("New Best could not bring your library over. Nothing was changed.\n\n{problem}"));
        }
        std::process::exit(1);
    }
    // A development build must not put itself in the startup list.
    if !cfg!(debug_assertions) && old_name::take_old_startup_entry() {
        if let Err(problem) = app.autolaunch().enable() {
            eprintln!("could not keep New Best starting with Windows: {problem}");
        }
    }
    Ok(())
}

/// A build under any other identifier is a copy made for testing, running beside the real app. It
/// must not take the hotkey or put popups and sounds over whatever is on screen.
fn is_test_copy<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> bool {
    app.config().identifier != IDENTIFIER
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let context = tauri::generate_context!();
    if std::env::args().any(|arg| arg == CLOSE_OWN_OBS) {
        return dev_restart::close_own_obs(&context.config().identifier);
    }
    tauri::Builder::default()
        // Must come first. A second copy of New Best does not start: it hands over to the one that is
        // already running, which comes to the front.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            tray::show_main_window(app);
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_libmpv::init())
        .plugin(hotkey::plugin())
        // "--hidden" is how the app knows Windows started it at login.
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![STARTED_AT_LOGIN]),
        ))
        .setup(|app| {
            // Before anything reads or writes the app's folders, or opens a web view.
            bring_old_library(app.handle())?;
            startup_log::start(app.handle());
            let data_dir = app.path().app_data_dir()?;
            let library = Library::open(&data_dir.join(newbest_core::db::FILE), &data_dir.join("thumbs"))?;
            let source_dir = library.source_dir()?;
            // A cleanup round never finished (e.g. a crash): nothing is deleted without "Finish".
            let _ = library.clear_pending_deletes();

            // The webview may only load local files from folders we allow.
            let scope = app.asset_protocol_scope();
            scope.allow_directory(library.thumbs_dir(), true)?;
            let previews = data_dir.join("previews");
            std::fs::create_dir_all(&previews)?;
            scope.allow_directory(&previews, true)?;
            let icons = data_dir.join("game-icons");
            std::fs::create_dir_all(&icons)?;
            scope.allow_directory(&icons, true)?;
            if let Some(dir) = &source_dir {
                scope.allow_directory(dir, true)?;
            }
            // The player's icons, as the mod draws them.
            if let Some(local) = std::env::var_os("LOCALAPPDATA") {
                for shared in old_name::shared_dirs(local.as_ref()) {
                    scope.allow_directory(shared.join(newbest_core::gd_profile::ICON_DIR), true)?;
                    scope.allow_directory(shared.join(newbest_core::gd_ingame::KIT_DIR), true)?;
                }
            }

            // Notification sounds live in a folder the user can add .wav files to.
            let sounds_dir = data_dir.join("sounds");
            if let Err(problem) = newbest_core::sounds::ensure_builtin(&sounds_dir) {
                eprintln!("could not prepare the sounds folder: {problem}");
            }

            app.manage(state::AppState::new(
                library,
                sounds_dir,
                data_dir.join("sound-cache"),
                data_dir.join("obs"),
            ));

            // Before OBS is started below: is it still open from before a code change?
            let takeover = dev_restart::detect(app.handle());

            // Start OBS while WebView2 initializes. Subscribe once the toast
            // window exists so early notifications have a destination.
            obs::autostart(app.handle());
            let own_obs = app.state::<state::AppState>().own_obs.root().to_path_buf();
            std::thread::spawn(move || {
                let start = std::time::Instant::now();
                loop {
                    newbest_core::obs::tidy_obs_docks();
                    newbest_core::obs_mark::mark(&own_obs);
                    let ms = if start.elapsed().as_secs() < 8 { 150 } else { 1000 };
                    std::thread::sleep(std::time::Duration::from_millis(ms));
                }
            });

            // The windows are created here, not automatically, so that no page
            // can call a command before the state above exists.
            // (Skips any window that already exists, in case the app was built
            // with a configuration that still creates them automatically.)
            // Unless Windows launched us at login, the main window appears once
            // its page has drawn. Armed before the windows exist so the page
            // can't report "ready" too early.
            let by_hand = dev_restart::opened_by_hand(app.handle());
            let interactive = !std::env::args().any(|arg| arg == STARTED_AT_LOGIN)
                && !((takeover || !by_hand) && dev_restart::was_hidden(app.handle()));
            if !by_hand {
                tray::launch_quietly();
            }
            if interactive {
                tray::show_when_ready();
            }
            for window in &app.config().app.windows {
                if app.get_webview_window(&window.label).is_none() {
                    let mut window = window.clone();
                    // A new web view otherwise takes the keyboard even while its window is hidden.
                    window.focus &= by_hand;
                    let built = tauri::WebviewWindowBuilder::from_config(app.handle(), &window)?.build()?;
                    // Set after building: a see-through window ignores a color given to the builder.
                    if window.label == "main" {
                        let _ = built.set_background_color(Some(tray::BOOT_BACKGROUND));
                    }
                }
            }

            startup_log::mark(app.handle(), "windows created");
            if interactive {
                tray::start_ready_timeout(app.handle());
            }
            tray::create(app)?;
            toast::prepare(app.handle());
            obs::connect(app.handle());
            gd::start(app.handle());
            stream_share::start(app.handle());

            if interactive && by_hand && !takeover {
                // The opening sound is only for an interactive launch.
                let state = app.state::<state::AppState>();
                if state.library.startup_sound().unwrap_or(true) {
                    let volume = state.library.popup_options().map(|o| o.volume).unwrap_or(70);
                    if volume > 0 {
                        if let Some(path) = newbest_core::sounds::startup_sound_path(&state.sound_cache_dir) {
                            newbest_core::sounds::play_tracked(
                                &newbest_core::sounds::at_volume(&path, volume, &state.sound_cache_dir),
                                newbest_core::sounds::startup_sound_length(),
                            );
                        }
                    }
                }
            }

            // A hotkey that is taken by another program must not stop the app starting.
            let wanted_hotkey = app.state::<state::AppState>().library.hotkey()?;
            if let Err(problem) = hotkey::apply(app.handle(), &wanted_hotkey) {
                eprintln!("{problem}");
            }

            if source_dir.is_some() {
                // Catch up on anything that changed while the app was closed,
                // then keep watching for new clips.
                level_folders::finish_cut_off(app.handle(), &app.state::<state::AppState>().library);
                commands::library::spawn_scan(app.handle().clone());
                live::start(app.handle());
                // Half-made videos from a join a crash cut off.
                if let Some(state) = app.try_state::<state::AppState>() {
                    let _ = newbest_core::join_runs::clean_up(&state.library);
                }
            }
            level_folders::start(app.handle());
            startup_log::mark(app.handle(), "setup finished");
            Ok(())
        })
        .on_window_event(tray::on_window_event)
        .invoke_handler(tauri::generate_handler![
            commands::media::check_tools,
            commands::library::get_settings,
            commands::library::set_source_dir,
            commands::library::set_sort_by_game,
            commands::library::start_scan,
            commands::library::list_clips,
            commands::library::list_folders,
            commands::library::create_folder,
            commands::library::move_clips,
            commands::library::get_clip,
            commands::app::reveal_in_folder,
            commands::app::open_mod_page,
            commands::app::import_sound,
            commands::library::set_favorite,
            commands::library::clip_audio_levels,
            commands::library::delete_clips,
            commands::library::clean_up_clips,
            commands::library::mark_pending_delete,
            commands::library::finish_pending_deletes,
            commands::library::discard_pending_deletes,
            commands::library::clip_keyframes,
            commands::library::clip_banner,
            commands::library::clip_poster,
            commands::library::set_clip_thumbnail,
            commands::library::gd_level_picture,
            commands::library::gd_level_stats,
            commands::library::gd_level_plays,
            commands::library::gd_level_deaths,
            commands::library::gd_tracker_status,
            commands::library::gd_import_tracker,
            commands::library::gd_remove_tracker,
            commands::library::gd_offers,
            commands::library::gd_sessions,
            commands::library::gd_history,
            commands::library::gd_answer_offer,
            commands::library::gd_set_copy,
            commands::library::gd_set_attempts,
            commands::library::clip_colour,
            commands::library::set_clip_notes,
            commands::library::storage_overview,
            commands::library::suggest_games,
            commands::library::assign_games,
            commands::library::list_game_programs,
            commands::library::link_game_program,
            commands::library::copy_clip_files,
            commands::library::cleanup_info,
            commands::library::cleanup_batch,
            commands::library::set_reviewed,
            commands::library::reset_reviewed,
            commands::library::share_clip,
            commands::library::clip_filmstrip,
            commands::library::export_trim,
            commands::join::join_clips,
            commands::join::cancel_join,
            commands::join::clip_percent,
            commands::library::rename_clip,
            commands::library::set_clip_game,
            commands::library::list_games,
            commands::library::rename_game,
            commands::library::clip_details,
            obs::get_obs_status,
            obs::set_replay_buffer,
            obs::get_obs_settings,
            obs::set_obs_settings,
            obs::launch_obs,
            obs::show_obs,
            obs::read_obs_setup,
            obs::apply_obs_setup,
            commands::app::get_app_prefs,
            commands::app::main_window_ready,
            commands::app::main_window_painted,
            commands::app::local_font,
            commands::library::gd_overview,
            commands::library::gd_wins,
            commands::library::gd_win_seen,
            commands::gd_card::gd_card,
            commands::gd_card::gd_card_save,
            commands::gd_card::gd_thumb_save,
            commands::gd_card::gd_card_favorite,
            commands::gd_card::gd_time_is_whole,
            commands::gd_game::gd_kit,
            commands::gd_game::gd_use_current_kit,
            commands::gd_game::gd_equip_kit,
            commands::gd_game::gd_remove_kit,
            commands::gd_game::gd_game_state,
            commands::gd_game::gd_play,
            commands::gd_game::gd_card_ready,
            commands::gd_game::gd_card_failed,
            commands::gd_game::gd_autoclip,
            commands::gd_game::set_gd_autoclip,
            commands::gd_game::gd_autoclip_note,
            commands::gd_todo::gd_todo_add,
            commands::gd_todo::gd_todo_remove,
            commands::gd_todo::gd_todo_order,
            commands::gd_todo::gd_todo_choices,
            commands::gd_todo::gd_set_rating,
            commands::gd_todo::gd_set_thoughts,
            commands::gd_todo::gd_set_youtube,
            commands::gd_todo::gd_open_youtube,
            commands::library::gd_faces,
            commands::library::gd_outlines,
            commands::library::gd_level_clips,
            commands::library::gd_level_videos,
            commands::library::gd_profile,
            commands::library::gd_bar_art,
            commands::library::gd_import,
            commands::library::gd_search,
            commands::library::gd_confirm_level,
            commands::library::gd_set_level,
            commands::library::gd_set_challenge,
            commands::library::gd_set_working,
            commands::library::gd_set_removed,
            commands::library::gd_set_favorite,
            commands::library::gd_mark_working,
            commands::library::gd_attempts,
            commands::library::gd_set_noclip,
            commands::library::gd_set_practice,
            commands::library::gd_set_percent,
            commands::library::gd_set_progress,
            commands::library::gd_clear_progress,
            commands::library::gd_set_beaten_date,
            commands::library::gd_add_video,
            commands::library::gd_beaten_in_game,
            commands::library::gd_lookup,
            obs::own_obs_status,
            stream_share::streaming_info,
            stream_share::set_stream_share,
            obs::install_own_obs,
            obs::recording_info,
            obs::set_recording,
            obs::recording_sizes,
            commands::library::gd_link_clips,
            commands::app::set_hotkey,
            commands::app::pause_hotkey,
            commands::app::set_popups,
            commands::app::set_popup_options,
            commands::app::open_sounds_folder,
            commands::app::test_popup,
            commands::app::set_start_with_windows,
            commands::app::set_startup_sound,
        ])
        .build(context)
        .expect("error while building tauri application")
        .run(|app, event| {
            // A cleanup round left open when the app closes deletes nothing.
            if let tauri::RunEvent::Exit = event {
                commands::join::stop_for_exit();
                gd::clear_status();
                if let Some(state) = app.try_state::<state::AppState>() {
                    let _ = state.library.clear_pending_deletes();
                    // Closing OBS takes a moment: don't leave frozen windows up.
                    for window in app.webview_windows().values() {
                        let _ = window.hide();
                    }
                    obs::quit(app);
                }
            }
        });
}
