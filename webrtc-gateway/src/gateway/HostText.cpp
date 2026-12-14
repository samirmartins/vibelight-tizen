#include "gateway/HostText.h"

#include <atomic>
#include <regex>

namespace gateway::hosttext {
namespace {
struct Row { std::string_view en, pt, es; };
// Keep one sentence per row. Placeholders must appear in all three columns.
constexpr Row Rows[] = {
    // Sidebar and window
    {"VibeLight", "VibeLight", "VibeLight"},
    {"VibeLight Gateway could not start.", "O Gateway VibeLight não conseguiu iniciar.", "El Gateway VibeLight no pudo iniciarse."},
    {"WebRTC gateway {0}", "Gateway WebRTC {0}", "Gateway WebRTC {0}"},
    {"Overview", "Visão geral", "Resumen"},
    {"TVs", "TVs", "TVs"},
    {"Settings", "Configurações", "Ajustes"},
    {"Exit", "Sair", "Salir"},
    {"Gateway running", "Gateway ligado", "Gateway activo"},
    {"Gateway stopped", "Gateway parado", "Gateway detenido"},
    {"Start gateway", "Iniciar gateway", "Iniciar gateway"},
    {"Stop gateway", "Parar gateway", "Detener gateway"},
    {"Working...", "Trabalhando...", "Trabajando..."},
    // Overview
    {"Start your gateway", "Inicie o gateway", "Inicia el gateway"},
    {"Start the gateway, then pair Sunshine and your TV.", "Inicie o gateway e depois pareie o Sunshine e a sua TV.", "Inicia el gateway y luego empareja Sunshine y tu TV."},
    {"Set up VibeLight", "Configure o VibeLight", "Configura VibeLight"},
    {"Finish the steps below.", "Conclua os passos abaixo.", "Completa los pasos de abajo."},
    {"Ready to play", "Pronto para jogar", "Listo para jugar"},
    {"Your TV can stream from this PC.", "Sua TV pode transmitir deste PC.", "Tu TV puede transmitir desde este PC."},
    {"Streaming now", "Transmitindo agora", "Transmitiendo ahora"},
    {"SETUP", "CONFIGURAÇÃO", "CONFIGURACIÓN"},
    {"Sunshine", "Sunshine", "Sunshine"},
    {"Paired", "Pareado", "Emparejado"},
    {"Pairing needed", "Falta parear", "Falta emparejar"},
    {"Unreachable", "Sem resposta", "Sin respuesta"},
    {"Pairing...", "Pareando...", "Emparejando..."},
    {"Not checked", "Não verificado", "Sin comprobar"},
    {"Pair with Sunshine", "Parear com o Sunshine", "Emparejar con Sunshine"},
    {"Check again", "Verificar de novo", "Comprobar de nuevo"},
    {"Enter this PIN in Sunshine: {0}", "Digite este PIN no Sunshine: {0}", "Introduce este PIN en Sunshine: {0}"},
    {"TV", "TV", "TV"},
    {"No TV authorized yet", "Nenhuma TV autorizada ainda", "Aún no hay ninguna TV autorizada"},
    {"1 TV authorized", "1 TV autorizada", "1 TV autorizada"},
    {"{0} TVs authorized", "{0} TVs autorizadas", "{0} TV autorizadas"},
    {"Pair a TV", "Parear uma TV", "Emparejar una TV"},
    {"Add another TV", "Adicionar outra TV", "Añadir otra TV"},
    {"Ready", "Pronto", "Listo"},
    {"Not ready", "Não pronto", "No listo"},
    {"Wake-on-LAN", "Wake-on-LAN", "Wake-on-LAN"},
    {"The TV knows this PC's network adapter.", "A TV conhece o adaptador de rede deste PC.", "La TV conoce el adaptador de red de este PC."},
    {"The PC has not reported its network adapter. Use a cable or enter the MAC on the TV.",
        "O PC não informou o adaptador de rede. Use cabo ou digite o MAC na TV.",
        "El PC no informó su adaptador de red. Usa un cable o escribe la MAC en la TV."},
    {"Checking the PC's network adapter...", "Verificando o adaptador de rede do PC...", "Comprobando el adaptador de red del PC..."},
    {"Pair Sunshine first.", "Pareie o Sunshine primeiro.", "Empareja Sunshine primero."},
    {"NOW STREAMING", "TRANSMITINDO AGORA", "TRANSMITIENDO AHORA"},
    {"Video", "Vídeo", "Vídeo"},
    {"Bitrate", "Bitrate", "Bitrate"},
    {"Duration", "Duração", "Duración"},
    {"ADDRESS FOR THE TV", "ENDEREÇO PARA A TV", "DIRECCIÓN PARA LA TV"},
    {"Port {0}", "Porta {0}", "Puerto {0}"},
    {"Copy", "Copiar", "Copiar"},
    {"Other addresses", "Outros endereços", "Otras direcciones"},
    {"No LAN address", "Sem rede local", "Sin red local"},
    // TVs page
    {"Only TVs you approve can connect. Each TV remembers this PC.", "Só as TVs que você aprovar se conectam. Cada TV lembra deste PC.", "Solo se conectan las TV que apruebes. Cada TV recuerda este PC."},
    {"PAIRING OPEN", "PAREAMENTO ABERTO", "EMPAREJAMIENTO ABIERTO"},
    {"On the TV: open VibeLight and choose {0}. Approve the request that appears here.",
        "Na TV: abra o VibeLight e escolha {0}. Aprove o pedido que aparecer aqui.",
        "En la TV: abre VibeLight y elige {0}. Aprueba la solicitud que aparezca aquí."},
    {"Close", "Fechar", "Cerrar"},
    {"PAIRING CLOSED", "PAREAMENTO FECHADO", "EMPAREJAMIENTO CERRADO"},
    {"Pairing opens for 15 minutes.", "O pareamento fica aberto por 15 minutos.", "El emparejamiento se abre durante 15 minutos."},
    {"AUTHORIZED TVS ({0} OF 16)", "TVS AUTORIZADAS ({0} DE 16)", "TV AUTORIZADAS ({0} DE 16)"},
    {"Streaming", "Transmitindo", "Transmitiendo"},
    {"Rename", "Renomear", "Renombrar"},
    {"Revoke", "Revogar", "Revocar"},
    {"Unnamed TV {0}", "TV sem nome {0}", "TV sin nombre {0}"},
    {"Paired {0}", "Pareada em {0}", "Emparejada el {0}"},
    {"last seen {0}", "vista {0}", "vista {0}"},
    {"never", "nunca", "nunca"},
    {"now", "agora", "ahora"},
    {"today {0}", "hoje {0}", "hoy {0}"},
    {"yesterday", "ontem", "ayer"},
    {"{0} days ago", "há {0} dias", "hace {0} días"},
    {"paired before names", "pareada antes dos nomes", "emparejada antes de los nombres"},
    {"PC certificate (SHA-256): compare it on the TV while pairing", "Certificado do PC (SHA-256): compare na TV ao parear", "Certificado del PC (SHA-256): compáralo en la TV al emparejar"},
    {"Show", "Mostrar", "Mostrar"},
    {"Hide", "Ocultar", "Ocultar"},
    {"Start the gateway to create this PC's private identity.", "Inicie o gateway para criar a identidade privada deste PC.", "Inicia el gateway para crear la identidad privada de este PC."},
    {"Rename TV", "Renomear TV", "Renombrar TV"},
    {"Name", "Nome", "Nombre"},
    {"Save", "Salvar", "Guardar"},
    {"Cancel", "Cancelar", "Cancelar"},
    {"Enter a name for the TV", "Digite um nome para a TV", "Escribe un nombre para la TV"},
    {"Use at most 32 characters", "Use no máximo 32 caracteres", "Usa como máximo 32 caracteres"},
    {"The name has an invalid character", "O nome tem um caractere inválido", "El nombre tiene un carácter no válido"},
    // Settings
    {"Changes apply at once.", "As mudanças valem na hora.", "Los cambios se aplican al momento."},
    {"WINDOWS", "WINDOWS", "WINDOWS"},
    {"LINUX", "LINUX", "LINUX"},
    {"Start with the desktop session", "Iniciar com a sessão da área de trabalho", "Iniciar con la sesión de escritorio"},
    {"Start minimized", "Iniciar minimizado", "Iniciar minimizado"},
    {"The gateway starts when you sign in to the desktop.", "O gateway inicia quando você entra na área de trabalho.", "El gateway se inicia al entrar en el escritorio."},
    {"Not available in this Linux build yet.", "Ainda não disponível nesta versão para Linux.", "Todavía no disponible en esta versión para Linux."},
    {"Start with Windows", "Iniciar com o Windows", "Iniciar con Windows"},
    {"The gateway waits in the tray, ready for the TV.", "O gateway espera na bandeja, pronto para a TV.", "El gateway espera en la bandeja, listo para la TV."},
    {"Start minimized to tray", "Iniciar minimizado na bandeja", "Iniciar minimizado en la bandeja"},
    {"Closing the window keeps the gateway in the tray. Use Exit to close it.", "Fechar a janela mantém o gateway na bandeja. Use Sair para encerrá-lo.", "Cerrar la ventana deja el gateway en la bandeja. Usa Salir para cerrarlo."},
    {"Language", "Idioma", "Idioma"},
    {"Automatic", "Automático", "Automático"},
    {"English", "English", "English"},
    {"Português (Brasil)", "Português (Brasil)", "Português (Brasil)"},
    {"Español", "Español", "Español"},
    {"SUNSHINE", "SUNSHINE", "SUNSHINE"},
    {"Host address", "Endereço do host", "Dirección del host"},
    {"Use localhost when Sunshine runs on this PC. Press Enter to save.", "Use localhost quando o Sunshine roda neste PC. Tecle Enter para salvar.", "Usa localhost cuando Sunshine se ejecuta en este PC. Pulsa Enter para guardar."},
    {"UPDATES AND SUPPORT", "ATUALIZAÇÕES E SUPORTE", "ACTUALIZACIONES Y SOPORTE"},
    {"Check for new versions", "Procurar novas versões", "Buscar nuevas versiones"},
    {"Off. Nothing is requested from the internet.", "Desligado. Nada é pedido à internet.", "Desactivado. No se pide nada a internet."},
    {"Checks GitHub once a day. Only public release data is read.", "Consulta o GitHub uma vez por dia. Só lê dados públicos das versões.", "Consulta GitHub una vez al día. Solo lee datos públicos de las versiones."},
    {"{0} is the latest version.", "{0} é a versão mais recente.", "{0} es la versión más reciente."},
    {"Version {0} is available on the VibeLight WebRTC releases page.", "A versão {0} está disponível na página de versões do VibeLight WebRTC.", "La versión {0} está disponible en la página de versiones de VibeLight WebRTC."},
    {"Logs", "Logs", "Logs"},
    {"Copy the log folder path for a bug report. Nothing is sent.", "Copie o caminho da pasta de logs para relatar um problema. Nada é enviado.", "Copia la ruta de la carpeta de logs para informar un problema. No se envía nada."},
    {"Copy path", "Copiar caminho", "Copiar ruta"},
    {"Log folder path copied.", "Caminho da pasta de logs copiado.", "Ruta de la carpeta de logs copiada."},
    {"Address copied.", "Endereço copiado.", "Dirección copiada."},
    {"Clipboard unavailable. Select and copy the text instead.", "Área de transferência indisponível. Selecione e copie o texto.", "Portapapeles no disponible. Selecciona y copia el texto."},
    {"ADVANCED", "AVANÇADO", "AVANZADO"},
    {"Recover an interrupted first-time setup. Existing identities and TV access are preserved.",
        "Recupere uma primeira configuração interrompida. Identidades e acesso das TVs são preservados.",
        "Recupera una primera configuración interrumpida. Se conservan las identidades y el acceso de las TV."},
    {"Recover setup", "Recuperar configuração", "Recuperar configuración"},
    // Confirmations
    {"Disconnect active streams and exit VibeLight? Games stay open on the PC.", "Desconectar as transmissões e sair do VibeLight? Os jogos continuam abertos no PC.", "¿Desconectar las transmisiones y salir de VibeLight? Los juegos siguen abiertos en el PC."},
    {"Exit VibeLight", "Sair do VibeLight", "Salir de VibeLight"},
    {"Disconnect active streams? Games stay open on the PC.", "Desconectar as transmissões? Os jogos continuam abertos no PC.", "¿Desconectar las transmisiones? Los juegos siguen abiertos en el PC."},
    {"Remove this TV's access and disconnect its active stream? Other TVs keep their access.", "Remover o acesso desta TV e desconectar a transmissão dela? As outras TVs continuam com acesso.", "¿Quitar el acceso de esta TV y desconectar su transmisión? Las demás TV conservan el acceso."},
    {"Revoke TV", "Revogar TV", "Revocar TV"},
    {"Recover an interrupted first-time setup? Incomplete files are preserved. Existing identities and pairings are never reset.",
        "Recuperar uma primeira configuração interrompida? Arquivos incompletos são preservados. Identidades e pareamentos nunca são apagados.",
        "¿Recuperar una primera configuración interrumpida? Se conservan los archivos incompletos. Las identidades y los emparejamientos nunca se borran."},
    {"Enter a local IPv4, ULA IPv6 or LAN hostname on the TV. Use [IPv6]:port for a custom port.",
        "Na TV, digite um IPv4 local, um IPv6 ULA ou o nome do PC na rede. Use [IPv6]:porta para uma porta diferente.",
        "En la TV, escribe una IPv4 local, una IPv6 ULA o el nombre del PC en la red. Usa [IPv6]:puerto para otro puerto."},
    // Tray
    {"Open VibeLight", "Abrir VibeLight", "Abrir VibeLight"},
    {"VibeLight WebRTC - running", "VibeLight WebRTC - ligado", "VibeLight WebRTC - activo"},
    {"VibeLight WebRTC - stopped", "VibeLight WebRTC - parado", "VibeLight WebRTC - detenido"},
    // TV approval window
    {"VibeLight WebRTC - Authorize TV", "VibeLight WebRTC - Autorizar TV", "VibeLight WebRTC - Autorizar TV"},
    {"Authorize this TV?", "Autorizar esta TV?", "¿Autorizar esta TV?"},
    {"A TV on your network asked to connect to this PC.", "Uma TV da sua rede pediu para se conectar a este PC.", "Una TV de tu red pidió conectarse a este PC."},
    {"REQUEST CODE: it must match the code on the TV", "CÓDIGO DO PEDIDO: deve ser igual ao da TV", "CÓDIGO DE LA SOLICITUD: debe coincidir con el de la TV"},
    {"Pairing closes in {0}", "O pareamento fecha em {0}", "El emparejamiento se cierra en {0}"},
    {"Show PC certificate", "Mostrar certificado do PC", "Mostrar certificado del PC"},
    {"Hide PC certificate", "Ocultar certificado do PC", "Ocultar certificado del PC"},
    {"Approve only a TV you are pairing right now.", "Aprove só uma TV que você está pareando agora.", "Aprueba solo una TV que estés emparejando ahora."},
    {"Decline", "Recusar", "Rechazar"},
    {"Authorize TV", "Autorizar TV", "Autorizar TV"},
    // Gateway status messages (main.cpp and Sunshine management)
    {"Start the gateway, then pair Sunshine and your TV. Startup does not require a paired TV.", "Inicie o gateway e depois pareie o Sunshine e a sua TV. Iniciar não exige uma TV pareada.", "Inicia el gateway y luego empareja Sunshine y tu TV. Iniciar no requiere una TV emparejada."},
    {"Gateway ready on port {0}. Pair with Sunshine, then choose Pair a TV.", "Gateway pronto na porta {0}. Pareie com o Sunshine e depois escolha Parear uma TV.", "Gateway listo en el puerto {0}. Empareja con Sunshine y luego elige Emparejar una TV."},
    {"Gateway stopped. Games remain open on the PC.", "Gateway parado. Os jogos continuam abertos no PC.", "Gateway detenido. Los juegos siguen abiertos en el PC."},
    {"Windows startup options saved.", "Opções de inicialização do Windows salvas.", "Opciones de inicio de Windows guardadas."},
    {"Setup complete. Use the tray icon to open VibeLight.", "Configuração concluída. Use o ícone da bandeja para abrir o VibeLight.", "Configuración completada. Usa el icono de la bandeja para abrir VibeLight."},
    {"Start the gateway before finishing setup.", "Inicie o gateway antes de concluir a configuração.", "Inicia el gateway antes de completar la configuración."},
    {"TV pairing open for up to 15 minutes. On the TV, choose Add PC and select this PC.", "Pareamento de TV aberto por até 15 minutos. Na TV, escolha Adicionar PC e selecione este PC.", "Emparejamiento de TV abierto hasta 15 minutos. En la TV, elige Añadir PC y selecciona este PC."},
    {"TV pairing closed. Existing authorizations were preserved.", "Pareamento de TV fechado. As autorizações existentes foram mantidas.", "Emparejamiento de TV cerrado. Se mantuvieron las autorizaciones existentes."},
    {"TV access revoked. Its open connections were closed.", "Acesso da TV revogado. As conexões dela foram fechadas.", "Acceso de la TV revocado. Se cerraron sus conexiones."},
    {"TV renamed.", "TV renomeada.", "TV renombrada."},
    {"Language saved.", "Idioma salvo.", "Idioma guardado."},
    {"Update check saved.", "Procura de versões salva.", "Búsqueda de versiones guardada."},
    {"Interrupted setup completed with the same identity. Press Start gateway.", "Configuração interrompida concluída com a mesma identidade. Clique em Iniciar gateway.", "Configuración interrumpida completada con la misma identidad. Pulsa Iniciar gateway."},
    {"Incomplete first-time setup preserved privately. Press Start gateway to try again.", "Primeira configuração incompleta preservada. Clique em Iniciar gateway para tentar de novo.", "Primera configuración incompleta conservada. Pulsa Iniciar gateway para intentarlo de nuevo."},
    {"No first-time recovery needed. Existing identity and pairings were preserved.", "Nenhuma recuperação necessária. A identidade e os pareamentos foram mantidos.", "No hace falta recuperar nada. Se mantuvieron la identidad y los emparejamientos."},
    {"Windows options were not saved. Check permissions and use a shorter application path.", "As opções do Windows não foram salvas. Verifique as permissões e use um caminho de aplicativo mais curto.", "No se guardaron las opciones de Windows. Revisa los permisos y usa una ruta de aplicación más corta."},
    {"Linux startup options were not saved. Check permissions and try again.", "As opções de inicialização do Linux não foram salvas. Verifique as permissões e tente novamente.", "No se guardaron las opciones de inicio de Linux. Revisa los permisos y vuelve a intentarlo."},
    {"Saved setup could not start. Check the private setup, then press Start gateway.", "A configuração salva não pôde iniciar. Verifique a configuração privada e clique em Iniciar gateway.", "La configuración guardada no pudo iniciarse. Revisa la configuración privada y pulsa Iniciar gateway."},
    {"Operation failed. Private files were preserved. Check the gateway setup.", "A operação falhou. Os arquivos privados foram preservados. Verifique a configuração do gateway.", "La operación falló. Se conservaron los archivos privados. Revisa la configuración del gateway."},
    {"Saved Windows options could not be read. Files and Windows startup were left unchanged.", "As opções salvas do Windows não puderam ser lidas. Arquivos e inicialização ficaram como estavam.", "No se pudieron leer las opciones guardadas de Windows. Los archivos y el inicio quedaron igual."},
    {"Windows startup could not be saved. Open Settings and try again.", "A inicialização do Windows não pôde ser salva. Abra Configurações e tente de novo.", "No se pudo guardar el inicio de Windows. Abre Ajustes e inténtalo de nuevo."},
    {"Sunshine is unreachable", "O Sunshine não responde", "Sunshine no responde"},
    {"Sunshine is reachable but this Gateway is not paired", "O Sunshine responde, mas este gateway não está pareado", "Sunshine responde, pero este gateway no está emparejado"},
    {"Sunshine is reachable and its pinned TLS connection succeeded", "O Sunshine responde e a conexão segura funcionou", "Sunshine responde y la conexión segura funcionó"},
    {"This Gateway is already paired with Sunshine", "Este gateway já está pareado com o Sunshine", "Este gateway ya está emparejado con Sunshine"},
    {"This Gateway is not paired with Sunshine", "Este gateway não está pareado com o Sunshine", "Este gateway no está emparejado con Sunshine"},
    {"Enter this PIN in Sunshine to continue pairing", "Digite este PIN no Sunshine para continuar o pareamento", "Introduce este PIN en Sunshine para continuar el emparejamiento"},
    {"Pairing is already in progress", "O pareamento já está em andamento", "El emparejamiento ya está en curso"},
    {"Sunshine pairing completed", "Pareamento com o Sunshine concluído", "Emparejamiento con Sunshine completado"},
    {"Sunshine rejected the pairing PIN", "O Sunshine recusou o PIN do pareamento", "Sunshine rechazó el PIN del emparejamiento"},
    {"Sunshine is already handling another pairing request", "O Sunshine já está atendendo outro pedido de pareamento", "Sunshine ya está atendiendo otra solicitud de emparejamiento"},
    {"Sunshine did not confirm the new pairing", "O Sunshine não confirmou o novo pareamento", "Sunshine no confirmó el nuevo emparejamiento"},
    {"Sunshine pairing failed", "O pareamento com o Sunshine falhou", "El emparejamiento con Sunshine falló"},
    {"Sunshine pairing did not complete", "O pareamento com o Sunshine não foi concluído", "El emparejamiento con Sunshine no se completó"},
    {"Sunshine host saved", "Host do Sunshine salvo", "Host de Sunshine guardado"},
    {"Unable to save the Sunshine host", "Não foi possível salvar o host do Sunshine", "No se pudo guardar el host de Sunshine"},
    {"Enter a hostname or IPv4 address without a URL or port", "Digite um nome ou endereço IPv4 sem URL nem porta", "Escribe un nombre o una dirección IPv4 sin URL ni puerto"},
    {"Disconnect the active stream before changing or checking Sunshine", "Desconecte a transmissão antes de mudar ou verificar o Sunshine", "Desconecta la transmisión antes de cambiar o comprobar Sunshine"},
    {"Finish Sunshine pairing before changing or checking the host", "Conclua o pareamento com o Sunshine antes de mudar ou verificar o host", "Completa el emparejamiento con Sunshine antes de cambiar o comprobar el host"},
    {"Sunshine reports pairing but local trust is unavailable; pairing was not replaced", "O Sunshine indica pareamento, mas a confiança local não está disponível; o pareamento não foi substituído", "Sunshine indica emparejamiento, pero la confianza local no está disponible; no se reemplazó el emparejamiento"},
    {"Theme", "Tema", "Tema"},
    {"Prism", "Prisma", "Prisma"},
    {"Emerald", "Esmeralda", "Esmeralda"},
    {"Midnight", "Meia-noite", "Medianoche"},
    {"Classic", "Clássico", "Clásico"},
    {"Use localhost when VibeShine / Sunshine runs on this PC. Press Enter to save.", "Use localhost quando o VibeShine / Sunshine roda neste PC. Pressione Enter para salvar.", "Usa localhost cuando VibeShine / Sunshine se ejecuta en este PC. Pulsa Intro para guardar."},
    {"For bug reports. Nothing is sent.", "Para relatar um problema. Nada é enviado.", "Para informar de un problema. No se envía nada."},
    {"Open folder", "Abrir pasta", "Abrir carpeta"},
    {"Signaling port (default 8000)", "Porta de sinalização (padrão 8000)", "Puerto de señalización (predeterminado 8000)"},
    {"Save port", "Salvar porta", "Guardar puerto"},
    {"Log folder opened.", "Pasta de logs aberta.", "Carpeta de logs abierta."},
    {"Could not open log folder.", "Não foi possível abrir a pasta de logs.", "No se pudo abrir la carpeta de logs."},
    {"Port must be between 1 and 65535.", "A porta deve estar entre 1 e 65535.", "El puerto debe estar entre 1 y 65535."},
    {"Theme saved.", "Tema salvo.", "Tema guardado."},
    {"Signaling port saved (restart gateway to apply).", "Porta de sinalização salva (reinicie o gateway para aplicar).", "Puerto de señalización guardado (reinicia el gateway para aplicarlo)."},
    {"Authorized TVs refreshed. No Sunshine query was sent.", "TVs autorizadas atualizadas. Nenhuma consulta ao Sunshine foi enviada.", "TV autorizadas actualizadas. No se consultó a Sunshine."},
    {"Sunshine management requires the Moonlight source", "A gestão do Sunshine exige a origem Moonlight", "La gestión de Sunshine requiere la fuente Moonlight"},
    {"Host saved; the explicit --host value remains active until restart", "Host salvo; o valor informado em --host continua valendo até reiniciar", "Host guardado; el valor indicado en --host sigue activo hasta reiniciar"},
    {"Unsupported Sunshine management command", "Comando de gestão do Sunshine não suportado", "Comando de gestión de Sunshine no admitido"},
    {"Sunshine TLS or certificate pinning failed", "Falha no TLS ou na fixação do certificado do Sunshine", "Falló el TLS o la fijación del certificado de Sunshine"},
    {"Sunshine responded with an invalid protocol response", "O Sunshine respondeu de forma inválida", "Sunshine respondió de forma no válida"},
    {"Pairing is in progress", "Pareamento em andamento", "Emparejamiento en curso"},
    {"Disconnect or stop the active stream before unpairing", "Desconecte ou pare a transmissão ativa antes de desparear", "Desconecta o detén la transmisión activa antes de desemparejar"},
    {"Local Sunshine trust was already unavailable", "A confiança local no Sunshine já não existia", "La confianza local en Sunshine ya no existía"},
    {"Local Sunshine trust was removed; Sunshine has no remote unpair endpoint", "Confiança local removida; o Sunshine não permite desparear remotamente", "Confianza local eliminada; Sunshine no permite desemparejar a distancia"},
    {"Local Sunshine trust was preserved", "A confiança local no Sunshine foi mantida", "Se conservó la confianza local en Sunshine"},
    {"No pairing operation is active", "Nenhum pareamento em andamento", "Ningún emparejamiento en curso"},
    {"VibeLight could not open its private setup. Close any other instance and check the application folder. Existing pairings were preserved.", "O VibeLight não conseguiu abrir a configuração privada. Feche outras instâncias e confira a pasta do aplicativo. Os pareamentos foram preservados.", "VibeLight no pudo abrir su configuración privada. Cierra otras instancias y revisa la carpeta de la aplicación. Los emparejamientos se conservaron."},
    {"Name unavailable", "Nome indisponível", "Nombre no disponible"},
};

std::string_view column(const Row& row, Language language)
{
    return language == Language::PtBr ? row.pt : language == Language::Es ? row.es : row.en;
}

std::string escape(std::string_view value)
{
    static const std::string special = R"(\^$.|?*+()[]{})";
    std::string result;
    for (const char character : value) {
        if (special.find(character) != std::string::npos) result += '\\';
        result += character;
    }
    return result;
}
}

Language resolveLanguage(std::string_view preference, std::string_view systemTag)
{
    if (preference == "en") return Language::En;
    if (preference == "pt-BR") return Language::PtBr;
    if (preference == "es") return Language::Es;
    if (systemTag.substr(0, 2) == "pt") return Language::PtBr;
    if (systemTag.substr(0, 2) == "es") return Language::Es;
    return Language::En;
}

std::string format(std::string pattern, std::initializer_list<std::string> values)
{
    int slot = 0;
    for (const auto& value : values) {
        const auto marker = "{" + std::to_string(slot++) + "}";
        for (auto at = pattern.find(marker); at != std::string::npos; at = pattern.find(marker, at + value.size()))
            pattern.replace(at, marker.size(), value);
    }
    return pattern;
}

const char* startupSaveError(bool onLinux)
{
    return onLinux ? "Linux startup options were not saved. Check permissions and try again."
                   : "Windows options were not saved. Check permissions and use a shorter application path.";
}

std::string text(Language language, std::string_view english)
{
    for (const auto& row : Rows)
        if (row.en == english) return std::string(column(row, language));
    if (language == Language::En) return std::string(english);
    // A sentence with values: match each template, capture the values and put them in the translation.
    for (const auto& row : Rows) {
        if (row.en.find("{0}") == std::string_view::npos) continue;
        std::string pattern = "^" + escape(row.en) + "$";
        for (int slot = 0; slot < 3; ++slot) {
            const auto marker = "\\{" + std::to_string(slot) + "\\}";
            for (auto at = pattern.find(marker); at != std::string::npos; at = pattern.find(marker))
                pattern.replace(at, marker.size(), "(.+)");
        }
        std::smatch match;
        const std::string input(english);
        if (std::regex_match(input, match, std::regex(pattern))) {
            std::string result(column(row, language));
            for (std::size_t slot = 1; slot < match.size() && slot <= 3; ++slot) {
                const auto marker = "{" + std::to_string(slot - 1) + "}";
                const auto value = match[slot].str();
                for (auto at = result.find(marker); at != std::string::npos; at = result.find(marker, at + value.size()))
                    result.replace(at, marker.size(), value);
            }
            return result;
        }
    }
    return std::string(english);
}

const std::vector<std::string_view>& keys()
{
    static const std::vector<std::string_view> list = [] {
        std::vector<std::string_view> result;
        for (const auto& row : Rows) result.push_back(row.en);
        return result;
    }();
    return list;
}

namespace {
std::atomic<int> active{static_cast<int>(Language::En)};
}
void setActiveLanguage(Language language) { active.store(static_cast<int>(language)); }
Language activeLanguage() { return static_cast<Language>(active.load()); }

} // namespace gateway::hosttext
