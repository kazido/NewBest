//! Core logic for the clip manager.
//!
//! Nothing in this crate knows about Tauri or the UI, so it can be built and
//! tested on its own with `cargo test`.

pub mod aredl;
mod auto_tags;
pub mod db;
pub mod error;
pub mod games;
pub mod gd;
pub mod gd_autoclip;
pub mod gd_card;
pub mod gd_cleanup;
pub mod gd_curve;
pub mod gd_deaths;
pub mod gd_history;
pub mod gd_faces;
pub mod gd_outlines;
pub mod gd_plays;
mod gd_tiny;
pub mod gd_recap;
pub mod gd_pictures;
pub mod gd_import;
pub mod gd_offers;
pub mod gd_ingame;
pub mod gd_launch;
pub mod gd_mod;
pub mod gd_name_links;
pub mod gd_profile;
pub mod gd_stats;
pub mod gd_search;
pub mod gd_todo;
pub mod gd_tracker;
pub mod gd_wins;
pub mod join_runs;
pub mod level_folders;
mod level_videos;
pub mod library;
pub mod live;
pub mod media;
pub mod obs;
pub mod obs_mark;
pub mod own_obs;
pub mod recording;
#[cfg(windows)]
pub mod recycle;
pub mod obs_setup;
pub mod organize;
pub mod scan;
pub mod setup;
pub mod sounds;
pub mod stream_share;

pub use error::{Error, Result};
