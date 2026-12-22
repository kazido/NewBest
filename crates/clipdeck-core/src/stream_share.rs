//! Streaming beside ClipDeck. Only one OBS can Game Capture a game, so while
//! another OBS is open, ClipDeck's OBS switches its own Game Capture off (its
//! Screen capture underneath keeps recording) and back on afterwards.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::obs::{open_socket, ObsConfig};
use crate::obs_setup::request;

/// The sources to keep off during a stream, so exactly these come back on.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Hidden {
    pub scene_uuid: String,
    pub items: Vec<u64>,
}

/// The Game Capture items to switch off in a `GetSceneItemList` answer: none
/// unless a Screen capture is on, or clips would be black.
fn game_captures_to_hide(list: &Value) -> Vec<u64> {
    let items = list["sceneItems"].as_array().map(Vec::as_slice).unwrap_or_default();
    let on = |kind: &'static str| items.iter().filter(move |i| i["inputKind"] == kind && i["sceneItemEnabled"] == true);
    if on("monitor_capture").next().is_none() {
        return Vec::new();
    }
    on("game_capture").filter_map(|i| i["sceneItemId"].as_u64()).collect()
}

/// Which sources of the scene on air should go off. Changes nothing, so the
/// answer can be saved before anything is switched.
pub fn plan(config: &ObsConfig) -> Result<Hidden, String> {
    let mut socket = open_socket(config, 0)?;
    let current = request(&mut socket, "GetCurrentProgramScene", json!({}))?;
    let scene_uuid = current["sceneUuid"].as_str().ok_or("OBS named no scene")?.to_string();
    let list = request(&mut socket, "GetSceneItemList", json!({ "sceneUuid": scene_uuid }))?;
    Ok(Hidden { items: game_captures_to_hide(&list), scene_uuid })
}

/// Switch those sources on or off. A source or scene the person has removed
/// meanwhile is skipped; any other failure is returned, to be tried again.
pub fn set_shown(config: &ObsConfig, hidden: &Hidden, on: bool) -> Result<(), String> {
    let mut socket = open_socket(config, 0)?;
    let scenes = request(&mut socket, "GetSceneList", json!({}))?;
    let scene_exists = scenes["scenes"].as_array().is_some_and(|all| all.iter().any(|s| s["sceneUuid"] == hidden.scene_uuid.as_str()));
    if !scene_exists {
        return Ok(());
    }
    let list = request(&mut socket, "GetSceneItemList", json!({ "sceneUuid": hidden.scene_uuid }))?;
    let present = |id: u64| list["sceneItems"].as_array().is_some_and(|all| all.iter().any(|i| i["sceneItemId"] == id));
    for &item in hidden.items.iter().filter(|&&id| present(id)) {
        let data = json!({ "sceneUuid": hidden.scene_uuid, "sceneItemId": item, "sceneItemEnabled": on });
        request(&mut socket, "SetSceneItemEnabled", data)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn game_capture_goes_off_only_when_the_screen_is_captured() {
        let item = |id: u64, kind: &str, on: bool| json!({ "sceneItemId": id, "inputKind": kind, "sceneItemEnabled": on });
        let game = item(2, "game_capture", true);
        let list = json!({ "sceneItems": [item(1, "monitor_capture", true), game, item(3, "game_capture", false)] });
        assert_eq!(game_captures_to_hide(&list), vec![2]);
        let without_screen = json!({ "sceneItems": [item(1, "monitor_capture", false), game] });
        assert_eq!(game_captures_to_hide(&without_screen), Vec::<u64>::new());
    }
}
