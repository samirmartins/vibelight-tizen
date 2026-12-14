#pragma once

#include <initializer_list>
#include <string>
#include <string_view>
#include <vector>

namespace gateway::hosttext {

// The gateway window in English, Brazilian Portuguese and Spanish, like the TV app. English sentences are the keys;
// a sentence with {0}, {1} is also matched as a template, so the gateway's own status messages translate too.
enum class Language { En, PtBr, Es };

// The saved choice (auto, en, pt-BR, es); auto follows Windows' display language.
Language resolveLanguage(std::string_view preference, std::string_view systemTag);
std::string text(Language language, std::string_view english);
const char* startupSaveError(bool onLinux);
std::string format(std::string pattern, std::initializer_list<std::string> values);
const std::vector<std::string_view>& keys();
// The language the window chose, shared with the tray menu and the TV approval window.
void setActiveLanguage(Language language);
Language activeLanguage();

} // namespace gateway::hosttext
