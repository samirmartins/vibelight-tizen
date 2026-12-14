#include "gateway/HostText.h"

#include <filesystem>
#include <fstream>
#include <iostream>
#include <iterator>
#include <regex>
#include <set>
#include <stdexcept>
#include <string>

namespace {
void require(bool value, const std::string& message) {
    if (!value) throw std::runtime_error(message);
}
}

// Every literal the windows pass to t(...) needs a row in the table: without one it stays in the language it was written in.
void everyWindowTextHasARow() {
    const std::set<std::string> brands{"VIBESHINE / SUNSHINE"};
    std::set<std::string> rows;
    for (const auto& key : gateway::hosttext::keys()) rows.insert(std::string(key));
    const auto sources = std::filesystem::path(__FILE__).parent_path().parent_path() / "src" / "gateway";
    const std::regex call(R"re(\bt\(([^;]*?"(?:[^"\\]|\\.)*"[^;]*?)\))re"), literal(R"re("((?:[^"\\]|\\.)*)")re");
    std::string missing;
    int calls = 0;
    for (const auto& entry : std::filesystem::directory_iterator(sources)) {
        if (entry.path().extension() != ".cpp" || entry.path().filename() == "HostText.cpp") continue;
        std::ifstream file(entry.path());
        const std::string code((std::istreambuf_iterator<char>(file)), std::istreambuf_iterator<char>());
        for (std::sregex_iterator at(code.begin(), code.end(), call), end; at != end; ++at, ++calls) {
            // The first argument only: stop at the parenthesis that closes t(.
            std::string argument = (*at)[1].str();
            int depth = 0;
            bool quoted = false;
            for (std::size_t i = 0; i < argument.size(); ++i) {
                const char c = argument[i];
                if (c == '"' && (i == 0 || argument[i - 1] != '\\')) quoted = !quoted;
                if (quoted) continue;
                if (c == '(') ++depth;
                if (c == ')' && depth-- == 0) { argument.resize(i); break; }
            }
            for (std::sregex_iterator text(argument.begin(), argument.end(), literal); text != std::sregex_iterator(); ++text) {
                const auto value = (*text)[1].str();
                if (!value.empty() && !rows.contains(value) && !brands.contains(value)) missing += "\n  " + value;
            }
        }
    }
    require(calls > 50, "the window sources were not found");
    require(missing.empty(), "Texts without a translation:" + missing);
}

// Every answer of a Sunshine action is shown in the window: {ok, code, message} results in main.cpp.
void everySunshineAnswerHasARow() {
    std::set<std::string> rows;
    for (const auto& key : gateway::hosttext::keys()) rows.insert(std::string(key));
    std::ifstream file(std::filesystem::path(__FILE__).parent_path().parent_path() / "src" / "main.cpp");
    const std::string code((std::istreambuf_iterator<char>(file)), std::istreambuf_iterator<char>());
    const std::regex result(R"re(\{\s*(?:true|false)\s*,(?:"(?:[^"\\]|\\.)*"|[^;{}"])*\})re"), literal(R"re("((?:[^"\\]|\\.)*)")re");
    std::string missing;
    int sentences = 0;
    for (std::sregex_iterator at(code.begin(), code.end(), result), end; at != end; ++at) {
        const std::string tuple = at->str();
        for (std::sregex_iterator text(tuple.begin(), tuple.end(), literal); text != end; ++text) {
            const auto value = (*text)[1].str();
            if (value.find(' ') == std::string::npos) continue;
            ++sentences;
            if (!rows.contains(value)) missing += "\n  " + value;
        }
    }
    require(sentences > 20, "the gateway answers were not found");
    require(missing.empty(), "Sunshine answers without a translation:" + missing);
}

int main() {
    using namespace gateway::hosttext;
    try {
        // The window follows the saved choice, or Windows' display language when the choice is automatic.
        require(resolveLanguage("auto", "pt-BR") == Language::PtBr && resolveLanguage("auto", "pt-PT") == Language::PtBr, "Portuguese");
        require(resolveLanguage("auto", "es-MX") == Language::Es && resolveLanguage("auto", "de-DE") == Language::En, "Spanish and fallback");
        require(resolveLanguage("en", "pt-BR") == Language::En && resolveLanguage("es", "en-US") == Language::Es, "A saved choice wins");
        // Every sentence of the window exists in the three languages, and the translations are real ones.
        std::set<std::string> seen;
        const std::set<std::string> same{"VibeLight", "Sunshine", "Wake-on-LAN", "Bitrate", "Logs", "OK", "English", "Español", "Português (Brasil)", "TV", "TVs", "WINDOWS", "LINUX", "SUNSHINE"};
        for (const auto& key : keys()) {
            require(seen.insert(std::string(key)).second, "Duplicate key: " + std::string(key));
            const auto pt = text(Language::PtBr, key), es = text(Language::Es, key);
            require(!pt.empty() && !es.empty(), "Missing translation: " + std::string(key));
            if (!same.contains(std::string(key))) {
                require(pt != key, "Untranslated Portuguese: " + std::string(key));
                require(es != key, "Untranslated Spanish: " + std::string(key));
            }
            for (int slot = 0; slot < 3; ++slot) {
                const auto marker = "{" + std::to_string(slot) + "}";
                require((key.find(marker) != std::string_view::npos) == (pt.find(marker) != std::string::npos)
                        && (key.find(marker) != std::string_view::npos) == (es.find(marker) != std::string::npos),
                        "Placeholder " + marker + " must survive translation: " + std::string(key));
            }
        }
        require(text(Language::En, "Stop gateway") == "Stop gateway", "English is the key");
        require(text(Language::PtBr, "Stop gateway") == "Parar gateway", "Portuguese text");
        require(text(Language::Es, "Stop gateway") == "Detener gateway", "Spanish text");
        // Sentences with values are matched as templates, so the gateway's own messages are translated too.
        require(text(Language::PtBr, "Gateway ready on port 8123. Pair with Sunshine, then choose Pair a TV.")
                    == "Gateway pronto na porta 8123. Pareie com o Sunshine e depois escolha Parear uma TV.", "Template from the gateway");
        require(format(text(Language::Es, "{0} TVs authorized"), {"3"}) == "3 TV autorizadas", "Format with a value");
        // The Linux window shares the sentences and adds three for what only Windows offers.
        require(text(Language::PtBr, "Start with the desktop session") == "Iniciar com a sessão da área de trabalho", "Linux startup, Portuguese");
        require(text(Language::Es, "Start with the desktop session") == "Iniciar con la sesión de escritorio", "Linux startup, Spanish");
        require(text(Language::PtBr, "Start minimized") == "Iniciar minimizado" && text(Language::Es, "Start minimized") == "Iniciar minimizado", "Linux minimized");
        require(text(Language::PtBr, "The gateway starts when you sign in to the desktop.") == "O gateway inicia quando você entra na área de trabalho.", "Linux startup hint, Portuguese");
        require(text(Language::Es, "The gateway starts when you sign in to the desktop.") == "El gateway se inicia al entrar en el escritorio.", "Linux startup hint, Spanish");
        require(text(Language::PtBr, "Not available in this Linux build yet.") == "Ainda não disponível nesta versão para Linux.", "Linux notice, Portuguese");
        require(text(Language::Es, "Not available in this Linux build yet.") == "Todavía no disponible en esta versión para Linux.", "Linux notice, Spanish");
        for (auto language : {Language::En, Language::PtBr, Language::Es}) {
            require(text(language, startupSaveError(false)).find("Windows") != std::string::npos,
                "Windows startup errors identify Windows");
            require(text(language, startupSaveError(true)).find("Linux") != std::string::npos,
                "Linux startup errors identify Linux");
        }
        require(text(Language::PtBr, "A sentence the table does not know") == "A sentence the table does not know", "Unknown text stays");
        // One language for the whole process: the window, the tray menu and the TV approval window.
        everyWindowTextHasARow();
        everySunshineAnswerHasARow();
        // Windows: the box shown when the gateway cannot start, and the PC without a readable name.
        for (const char* sentence : {"VibeLight could not open its private setup. Close any other instance and check the application folder. Existing pairings were preserved.",
                 "Name unavailable"})
            require(text(Language::PtBr, sentence) != sentence && text(Language::Es, sentence) != sentence, std::string("Not translated: ") + sentence);
        // The TV address is drawn large: at the smallest window width it holds 15 characters.
        require(text(Language::En, "No LAN address").size() <= 15 && text(Language::PtBr, "No LAN address").size() <= 15
                    && text(Language::Es, "No LAN address").size() <= 15, "The no-network notice is cut off in the address field");
        // The theme list is named in the chosen language too.
        require(text(Language::En, "Classic") == "Classic" && text(Language::PtBr, "Classic") == "Clássico" && text(Language::Es, "Classic") == "Clásico", "Classic theme");
        require(text(Language::PtBr, "Midnight") == "Meia-noite" && text(Language::PtBr, "Prism") == "Prisma" && text(Language::PtBr, "Emerald") == "Esmeralda", "Theme names");
        require(activeLanguage() == Language::En, "English until the window chooses");
        setActiveLanguage(Language::Es);
        require(activeLanguage() == Language::Es, "The chosen language is shared");
        setActiveLanguage(Language::En);
        // The gateway's status sentences are covered.
        for (const char* status : {"Gateway stopped. Games remain open on the PC.", "TV access revoked. Its open connections were closed.",
                 "TV pairing closed. Existing authorizations were preserved.", "Sunshine is unreachable", "Sunshine pairing completed",
                 "Sunshine is reachable but this Gateway is not paired", "Enter this PIN in Sunshine to continue pairing",
                 "Disconnect the active stream before changing or checking Sunshine", "Sunshine pairing failed",
                 "This Gateway is already paired with Sunshine", "Sunshine is reachable and its pinned TLS connection succeeded",
                 "Theme saved.", "Signaling port saved (restart gateway to apply).", "Authorized TVs refreshed. No Sunshine query was sent."})
            require(text(Language::PtBr, status) != status && text(Language::Es, status) != status, std::string("Status not translated: ") + status);
    } catch (const std::exception& error) {
        std::cerr << "HostTextTest failed: " << error.what() << '\n';
        return 1;
    }
    std::cout << "HostTextTest passed\n";
    return 0;
}
