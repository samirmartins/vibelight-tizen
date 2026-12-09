#include "gateway/TvLabels.h"
#include "gateway/PrivateRuntimeFile.h"

#include <nlohmann/json.hpp>

#include <stdexcept>

namespace gateway {
namespace {
void requireId(std::string_view id)
{
    if (id.size() != 32 || id.find_first_not_of("0123456789abcdef") != std::string_view::npos)
        throw std::invalid_argument("Invalid TV id");
}
}

TvLabels::TvLabels(std::filesystem::path file) : file_(std::move(file))
{
    try {
        const auto text = readPrivateRuntimeFile(file_);
        if (!text || text->size() > 65536) return;
        const auto value = nlohmann::json::parse(*text);
        if (!value.is_object() || value.value("version", 0) != 1 || !value.contains("tvs") || !value.at("tvs").is_object()
            || value.at("tvs").size() > 16) return;
        std::map<std::string, TvLabel> loaded;
        for (const auto& [id, item] : value.at("tvs").items()) {
            requireId(id);
            TvLabel label{item.at("name").get<std::string>(), item.at("pairedAt").get<std::int64_t>(),
                item.at("lastSeen").get<std::int64_t>()};
            if (!label.name.empty()) label.name = validName(label.name);
            if (label.pairedAt < 0 || label.lastSeen < 0) return;
            loaded.emplace(id, label);
        }
        labels_ = std::move(loaded);
    } catch (...) {
        labels_.clear(); // Damaged labels are only names: start without them.
    }
}

std::string TvLabels::validName(std::string_view name)
{
    const auto first = name.find_first_not_of(' ');
    if (first == std::string_view::npos) throw std::invalid_argument("Enter a name for the TV");
    name = name.substr(first, name.find_last_not_of(' ') - first + 1);
    if (name.size() > 32) throw std::invalid_argument("Use at most 32 characters");
    for (const unsigned char character : name)
        if (character < 0x20 || character == 0x7f) throw std::invalid_argument("The name has an invalid character");
    return std::string(name);
}

std::map<std::string, TvLabel> TvLabels::all() const
{
    const std::lock_guard lock(mutex_);
    return labels_;
}

void TvLabels::rename(std::string_view id, std::string_view name)
{
    requireId(id);
    const auto clean = validName(name);
    const std::lock_guard lock(mutex_);
    labels_[std::string(id)].name = clean;
    persist();
}

void TvLabels::paired(std::string_view id, std::int64_t now)
{
    requireId(id);
    const std::lock_guard lock(mutex_);
    auto& label = labels_[std::string(id)];
    label.pairedAt = now;
    label.lastSeen = now;
    persist();
}

bool TvLabels::seen(std::string_view id, std::int64_t now)
{
    requireId(id);
    const std::lock_guard lock(mutex_);
    auto& label = labels_[std::string(id)];
    if (label.lastSeen != 0 && now - label.lastSeen < 60) return false;
    label.lastSeen = now;
    persist();
    return true;
}

void TvLabels::forget(std::string_view id)
{
    const std::lock_guard lock(mutex_);
    if (labels_.erase(std::string(id))) persist();
}

void TvLabels::persist()
{
    while (labels_.size() > 16) labels_.erase(labels_.begin());
    nlohmann::json tvs = nlohmann::json::object();
    for (const auto& [id, label] : labels_)
        tvs[id] = {{"name", label.name}, {"pairedAt", label.pairedAt}, {"lastSeen", label.lastSeen}};
    writePrivateRuntimeFile(file_, nlohmann::json{{"version", 1}, {"tvs", tvs}}.dump());
}

} // namespace gateway
