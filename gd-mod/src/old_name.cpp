// New Best was called ClipDeck before 1.0. This is the one place in the mod that still knows it:
// the first time, it brings over the folder shared with the app and what the old mod had saved.
#include "shared.hpp"

using namespace geode::prelude;

static std::filesystem::path carryShared() {
    wchar_t* value = nullptr;
    size_t len = 0;
    _wdupenv_s(&value, &len, L"LOCALAPPDATA");
    auto base = std::filesystem::path(value ? value : L".");
    free(value);
    auto now = base / "NewBest";
    auto before = base / "ClipDeck";
    auto log = "gd-attempts.jsonl";

    std::error_code ec;
    if (std::filesystem::exists(now / log, ec) || !std::filesystem::exists(before / log, ec)) return now;

    std::filesystem::create_directories(now, ec);
    auto how = std::filesystem::copy_options::recursive | std::filesystem::copy_options::overwrite_existing;
    for (auto name : {"gd-levels.json", "gd-player.json", "gd-kits", "gd-player", "gd-cards"}) {
        if (ec) return before;
        if (std::filesystem::exists(before / name, ec)) std::filesystem::copy(before / name, now / name, how, ec);
    }
    // The log last and in one step: the app follows once it is there. Until then, stay with the
    // old folder, where the app still looks.
    auto part = now / "gd-attempts.partial";
    if (!ec) std::filesystem::copy_file(before / log, part, std::filesystem::copy_options::overwrite_existing, ec);
    if (!ec) std::filesystem::rename(part, now / log, ec);
    return ec ? before : now;
}

std::filesystem::path sharedDir() {
    static auto const dir = carryShared();
    return dir;
}

// Favorite start positions and keys, saved by Geode under the mod's old id.
$on_mod(Loaded) {
    auto mod = Mod::get();
    if (mod->getSavedValue<bool>("carried-over")) return;
    auto before = dirs::getModsSaveDir() / "clipdeck.attempt_log_test";
    std::error_code ec;
    for (auto file : {"saved.json", "settings.json"}) {
        if (std::filesystem::exists(before / file, ec)) {
            std::filesystem::create_directories(mod->getSaveDir(), ec);
            std::filesystem::copy_file(before / file, mod->getSaveDir() / file, std::filesystem::copy_options::overwrite_existing, ec);
        }
        if (ec) return;
    }
    if (!mod->loadData()) return;
    mod->setSavedValue("carried-over", true);
    (void)mod->saveData();
}
