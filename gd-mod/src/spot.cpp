// Practicing from start positions without leaving the level.
//
// In a level with linked copies, the game's own "previous / next start position"
// keys go through every copy's start positions. Holding one key marks the one
// you're on as the favorite (in practice mode, your last checkpoint), and another
// jumps to it (after Skate's session marker).
//
// Each is made again in the level being played, which is never changed, and the
// game treats it like any start position: its test mode, which saves no percent,
// completion, coins, orbs or rewards. Attempts and jumps still count. From 0 is
// a normal attempt again.
#include "shared.hpp"
#include <Geode/Geode.hpp>
#include <Geode/loader/SettingV3.hpp>
#include <Geode/modify/PlayLayer.hpp>
#include <Geode/modify/UILayer.hpp>
#include <Geode/utils/string.hpp>
#include <algorithm>
#include <chrono>
#include <cmath>
#include <map>
#include <thread>

using namespace geode::prelude;

namespace {

// Start positions of different copies closer than this, in percent, are offered
// as one.
constexpr float APART = 5.f;

// Whether a saved level is this one: by ID, or by name for one made on this PC.
bool isLevel(matjson::Value const& saved, int id, std::string const& name) {
    auto savedId = saved["id"].asInt().unwrapOr(0);
    if (savedId > 0 || id > 0) return savedId == id;
    return utils::string::toLower(saved["name"].asString().unwrapOr("")) == utils::string::toLower(name);
}

std::vector<matjson::Value> spots() {
    return Mod::get()->getSavedValue<std::vector<matjson::Value>>("spots");
}

// The newest favorite that belongs to this level: marked in it, or in a copy of
// it, as the game records or New Best links them.
std::optional<StartPosData> favoriteFor(GJGameLevel* level) {
    int id = level->m_levelID.value();
    std::string name = level->m_levelName;
    int original = level->m_originalLevel.value();
    auto info = id > 0 ? savedInfo(id) : matjson::Value(nullptr);
    std::optional<StartPosData> found;
    int64_t newest = 0;
    for (auto const& spot : spots()) {
        int from = spot["original"].asInt().unwrapOr(0);
        bool belongs = isLevel(spot, id, name) || (id > 0 && from == id)
            // Set in what this is a copy of, or in another copy of it.
            || (original > 0 && (from == original || spot["id"].asInt().unwrapOr(0) == original));
        if (!belongs && info.contains("copies")) {
            for (auto const& copy : info["copies"]) {
                belongs = belongs || isLevel(spot, copy["id"].asInt().unwrapOr(0), copy["name"].asString().unwrapOr(""));
            }
        }
        auto at = spot["at_ms"].asInt().unwrapOr(0);
        if (belongs && at >= newest) {
            newest = at;
            found = StartPosData{
                static_cast<float>(spot["x"].asDouble().unwrapOr(0.0)),
                static_cast<float>(spot["y"].asDouble().unwrapOr(0.0)),
                spot["object"].asString().unwrapOr(""),
            };
        }
    }
    return found;
}

bool samePlace(CCPoint at, StartPosData const& data) {
    return std::abs(at.x - data.x) < 1.f && std::abs(at.y - data.y) < 1.f;
}

}

class $modify(SpotPlayLayer, PlayLayer) {
    // One to switch to, and how far into the level it is.
    struct Place {
        StartPosData data;
        float percent = 0.f;
    };

    struct Fields {
        // Keys pressed while the level is still loading, or closing, do nothing.
        bool playing = false;
        // Whether New Best links copies to this level, and their start positions
        // once read, in order.
        bool linked = false;
        std::vector<Place> places;
        // Which reading of the copies this level is waiting for.
        int reading = 0;
        // The start positions made here, by their text. Nothing played from one
        // counts.
        std::map<std::string, Ref<StartPosObject>> made;
        // Where the jump to the favorite was made from.
        Ref<StartPosObject> from;
    };

    // The text of the start position being played from, if it was made here.
    std::string const* madeText() {
        if (!m_startPosObject) return nullptr;
        for (auto const& [text, object] : m_fields->made) {
            if (object.data() == m_startPosObject) return &text;
        }
        return nullptr;
    }

    // A start position like the saved one, belonging to no level.
    StartPosObject* make(StartPosData const& data) {
        auto f = m_fields.self();
        if (auto found = f->made.find(data.object); found != f->made.end()) return found->second.data();
        if (data.object.empty()) return nullptr;
        auto object = newStartPos({data.x, data.y});
        if (!object) return nullptr;
        object->loadSettingsFromString(data.object);
        f->made[data.object] = object;
        return object;
    }

    // As the game counts percent: by time in newer levels, by distance in older.
    float percentAt(float x, float y) {
        if (m_level->m_timestamp > 0) {
            float end = this->timeForPos({m_levelLength, 0.f}, 0, 0, false, 0);
            if (end > 0.f) return this->timeForPos({x, y}, 0, 0, false, 0) / end * 100.f;
        }
        return m_levelLength > 0.f ? x / m_levelLength * 100.f : 0.f;
    }

    // Reads the linked copies' start positions, away from the game thread so a
    // big level costs no time.
    void readCopies() {
        auto f = m_fields.self();
        int id = m_level->m_levelID.value();
        if (id <= 0 || m_level->isPlatformer()) return;
        auto info = savedInfo(id);
        if (!info.contains("copies") || info["copies"].size() == 0) return;
        // Merging switched off in New Best: the level is as if nothing were linked.
        if (info["own_starts_only"].asBool().unwrapOr(false)) return;
        f->linked = true;
        static int readings = 0;
        int reading = f->reading = ++readings;
        std::thread([reading, levels = copyData(info["copies"])] {
            auto found = startPositionsIn(levels);
            queueInMainThread([reading, found = std::move(found)] {
                auto play = static_cast<SpotPlayLayer*>(PlayLayer::get());
                if (play && play->m_fields->reading == reading) play->takeStartPositions(found);
            });
        }).detach();
    }

    void takeStartPositions(std::vector<StartPosData> const& found) {
        auto f = m_fields.self();
        for (auto const& data : found) {
            // Past the end: from another version of the level.
            if (data.x >= m_levelLength) continue;
            // The very same one twice is one, or switching could never pass it.
            if (std::ranges::any_of(f->places, [&](Place const& place) { return place.data.object == data.object; })) continue;
            f->places.push_back({data, this->percentAt(data.x, data.y)});
        }
        std::ranges::stable_sort(f->places, {}, &Place::percent);
    }

    // The ones to switch between, in order. All of one copy's are kept, however
    // close; one near another copy's is left out, keeping the favorite over its
    // neighbors, and otherwise the earlier one.
    std::vector<Place> offered() {
        std::vector<Place> kept;
        auto favorite = favoriteFor(m_level);
        if (favorite) {
            // It counts as its copy's, so that copy's others stay beside it. One
            // that is no copy's is only an extra stop.
            for (auto const& place : m_fields->places) {
                if (samePlace({place.data.x, place.data.y}, *favorite)) {
                    favorite->copy = place.data.copy;
                    break;
                }
            }
            kept.push_back({*favorite, this->percentAt(favorite->x, favorite->y)});
        }
        for (auto const& place : m_fields->places) {
            // The favorite's own spot is in already.
            if (favorite && samePlace({place.data.x, place.data.y}, *favorite)) continue;
            bool clear = std::ranges::all_of(kept, [&](Place const& other) {
                return other.data.copy < 0 || place.data.copy == other.data.copy
                    || std::abs(place.percent - other.percent) >= APART;
            });
            if (clear) kept.push_back(place);
        }
        std::ranges::stable_sort(kept, {}, &Place::percent);
        return kept;
    }

    // The game sets test mode with every start position. Made sure of again
    // where it saves, so nothing from one of these can ever count.
    void destroyPlayer(PlayerObject* player, GameObject* object) {
        if (this->madeText()) m_isTestMode = true;
        PlayLayer::destroyPlayer(player, object);
    }

    void levelComplete() {
        if (this->madeText()) m_isTestMode = true;
        PlayLayer::levelComplete();
    }

    void onQuit() {
        if (this->madeText()) m_isTestMode = true;
        m_fields->playing = false;
        PlayLayer::onQuit();
    }

    void setupHasCompleted() {
        PlayLayer::setupHasCompleted();
        m_fields->playing = true;
        if (m_level) this->readCopies();
    }

    bool canRestart() {
        // A full restart in a platformer would lose the checkpoints it saves.
        return m_fields->playing && !m_isPaused && !m_hasCompletedLevel && !m_levelEndAnimationStarted
            && m_level && !m_level->isPlatformer();
    }

    // Restarts the level from a start position, or from 0 with none.
    void restartFrom(StartPosObject* startPos) {
        leaveAttempt();
        // Test mode goes on with a start position and off with none, so progress
        // counts again from the next run from 0.
        this->setActiveStartPosObject(startPos);
        // As the game switches start positions itself; checkpoints go too.
        this->resetLevelFromStart();
        this->updateVisibility(0.f);
        this->updateCamera(0.f);
        this->updateTestModeLabel();
        this->startMusic();
    }

    // Moves to the next (1) or previous (-1) start position, 0 being one of the
    // stops, or straight to 0 (0). False leaves the key to the game.
    bool switchStartPos(int step) {
        if (!m_level || m_level->isPlatformer()) return false;
        // With no linked copies there is only the favorite to offer, and only
        // where the game's own switcher has nothing.
        if (!m_fields->linked) {
            auto own = this->getStartPosObjectsForCurrentMode();
            if (own && own->count() > 0) return false;
        }
        auto places = this->offered();
        if (places.empty()) return false;
        if (!this->canRestart()) return true;

        auto current = m_startPosObject;
        float now = current ? this->percentAt(current->getStartPos().x, current->getStartPos().y) : -1.f;
        Place const* to = nullptr;
        // By its place in the list when it is one of them, so that ones too close
        // to tell apart by percent are all reached.
        auto text = this->madeText();
        auto here = !text ? places.end()
            : std::ranges::find_if(places, [&](Place const& place) { return place.data.object == *text; });
        if (step != 0 && here != places.end()) {
            if (step > 0 && here + 1 != places.end()) to = &*(here + 1);
            if (step < 0 && here != places.begin()) to = &*(here - 1);
        }
        else if (step > 0) {
            auto next = std::ranges::find_if(places, [&](Place const& place) { return place.percent > now + .01f; });
            if (next != places.end()) to = &*next;
        }
        else if (step < 0) {
            for (auto const& place : places) {
                if (!current || place.percent < now - .01f) to = &place;
            }
        }
        if (to) {
            if (auto made = this->make(to->data)) this->restartFrom(made);
        }
        else if (current) this->restartFrom(nullptr);
        return true;
    }

    // To the favorite. Pressed there again: from 0 in a level with linked copies,
    // else back to where the jump was made from.
    void loadSpot() {
        auto f = m_fields.self();
        if (!this->canRestart()) return;
        // Jumping restarts the level, which would clear the checkpoints placed.
        if (m_isPracticeMode && this->getLastCheckpoint()) return;
        auto favorite = favoriteFor(m_level);
        if (!favorite) return;
        if (this->madeText() && samePlace(m_startPosObject->getStartPos(), *favorite)) {
            this->restartFrom(f->linked ? nullptr : f->from.data());
            return;
        }
        auto made = this->make(*favorite);
        if (!made) return;
        f->from = m_startPosObject;
        this->restartFrom(made);
    }

    // What holding the key would mark: the last checkpoint in practice mode, or
    // else the start position being played from.
    std::optional<StartPosData> markable() {
        if (m_isPracticeMode) {
            if (auto checkpoint = this->getLastCheckpoint()) {
                // A platformer has no jumping back.
                if (m_level->isPlatformer()) return std::nullopt;
                return startPosAt(checkpoint, this);
            }
        }
        auto startPos = m_startPosObject;
        if (!startPos) return std::nullopt;
        auto text = this->madeText();
        auto at = startPos->getStartPos();
        return StartPosData{at.x, at.y, text ? *text : std::string(startPos->getSaveString(this))};
    }

    // Marks the favorite. Nothing is shown while playing: a sound says it worked.
    void saveSpot() {
        if (!m_fields->playing || !m_level) return;
        auto marked = this->markable();
        if (!marked) {
            if (m_isPaused) Notification::create("No start position to save", NotificationIcon::Warning)->show();
            return;
        }

        int id = m_level->m_levelID.value();
        std::string name = m_level->m_levelName;
        auto all = spots();
        std::erase_if(all, [&](matjson::Value const& spot) { return isLevel(spot, id, name); });
        all.push_back(matjson::makeObject({
            {"id", id},
            {"name", name},
            {"original", m_level->m_originalLevel.value()},
            {"x", marked->x},
            {"y", marked->y},
            {"object", marked->object},
            {"at_ms", nowMs()},
        }));
        Mod::get()->setSavedValue("spots", all);
        // Now rather than on closing, so a crash doesn't lose it.
        (void)Mod::get()->saveData();

        FMODAudioEngine::sharedEngine()->playEffect("buyItem01.ogg");
        if (m_isPaused) Notification::create("Favorite start position saved", NotificationIcon::Success)->show();
    }
};

// The game's own keys for switching start positions, which outside its editor and
// practice mode do nothing.
class $modify(SwitchUILayer, UILayer) {
    bool handleAction(int action, bool down, double timestamp) {
        auto play = static_cast<SpotPlayLayer*>(PlayLayer::get());
        if (down && play) {
            std::optional<int> step;
            if (action == static_cast<int>(GJActionID::StartPosNext)) step = 1;
            if (action == static_cast<int>(GJActionID::StartPosPrev)) step = -1;
            if (action == static_cast<int>(GJActionID::StartPosNone)) step = 0;
            if (step && play->switchStartPos(*step)) return true;
        }
        return UILayer::handleAction(action, down, timestamp);
    }
};

static void onSpotKey(char const* setting, void (SpotPlayLayer::*action)()) {
    listenForKeybindSettingPresses(setting, [action](Keybind const&, bool down, bool repeat, double) {
        auto play = PlayLayer::get();
        if (play && down && !repeat) (static_cast<SpotPlayLayer*>(play)->*action)();
    });
}

// Saving takes a hold, so a tap never overwrites the favorite.
static constexpr auto HOLD_TO_SAVE = std::chrono::milliseconds(500);

static void onSaveKey() {
    listenForKeybindSettingPresses("spot-set", [](Keybind const&, bool down, bool repeat, double) {
        // Changed by every press and release, so letting go early cancels the wait.
        static int held = 0;
        if (repeat) return;
        int press = ++held;
        if (!down) return;
        std::thread([press] {
            std::this_thread::sleep_for(HOLD_TO_SAVE);
            queueInMainThread([press] {
                auto play = PlayLayer::get();
                if (play && press == held) static_cast<SpotPlayLayer*>(play)->saveSpot();
            });
        }).detach();
    });
}

$on_mod(Loaded) {
    onSaveKey();
    onSpotKey("spot-load", &SpotPlayLayer::loadSpot);
}
