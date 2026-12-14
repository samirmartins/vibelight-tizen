#include "gateway/HostText.h"

#include <iostream>
#include <set>
#include <stdexcept>
#include <string>

namespace {
void require(bool value, const std::string& message) {
    if (!value) throw std::runtime_error(message);
}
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
        require(activeLanguage() == Language::En, "English until the window chooses");
        setActiveLanguage(Language::Es);
        require(activeLanguage() == Language::Es, "The chosen language is shared");
        setActiveLanguage(Language::En);
        // The gateway's status sentences are covered.
        for (const char* status : {"Gateway stopped. Games remain open on the PC.", "TV access revoked. Its open connections were closed.",
                 "TV pairing closed. Existing authorizations were preserved.", "Sunshine is unreachable", "Sunshine pairing completed",
                 "Sunshine is reachable but this Gateway is not paired", "Enter this PIN in Sunshine to continue pairing",
                 "Disconnect the active stream before changing or checking Sunshine", "Sunshine pairing failed",
                 "This Gateway is already paired with Sunshine", "Sunshine is reachable and its pinned TLS connection succeeded"})
            require(text(Language::PtBr, status) != status && text(Language::Es, status) != status, std::string("Status not translated: ") + status);
    } catch (const std::exception& error) {
        std::cerr << "HostTextTest failed: " << error.what() << '\n';
        return 1;
    }
    std::cout << "HostTextTest passed\n";
    return 0;
}
