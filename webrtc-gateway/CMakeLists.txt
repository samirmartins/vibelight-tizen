# All dependencies must already exist locally. No implicit fetch or script bootstrap.
if(NOT EXISTS "${CMAKE_CURRENT_SOURCE_DIR}/third_party/json/single_include/nlohmann/json.hpp")
    message(FATAL_ERROR "Verified JSON source is missing")
endif()
add_library(vg_json INTERFACE)
target_include_directories(vg_json SYSTEM INTERFACE third_party/json/single_include)
set(ENET_NO_INSTALL ON CACHE BOOL "" FORCE)
add_subdirectory(third_party/moonlight-common-c EXCLUDE_FROM_ALL)
target_link_libraries(moonlight-common-c PRIVATE OpenSSL::Crypto)

add_library(vg_core src/gateway/ClientAuthorization.cpp
    src/gateway/HostIdentity.cpp
    src/gateway/ArtworkTransfer.cpp
    src/gateway/PrivateRuntimeFile.cpp src/gateway/TvPairing.cpp src/gateway/TvLabels.cpp
    src/gateway/UiPreferences.cpp src/gateway/ReleaseCheck.cpp src/gateway/HostText.cpp
    src/gateway/ThemePalette.cpp
    src/gateway/HostViewModel.cpp
    src/gateway/HostWindowLayout.cpp
    src/gateway/HostWindowStyle.cpp
    src/gateway/HostWindowController.cpp
    src/gateway/ApplicationArtworkCache.cpp src/gateway/GatewayLifecycle.cpp
    src/gateway/GatewayProtocol.cpp src/gateway/ServiceIpcProtocol.cpp
    src/gateway/ManagementIpcProtocol.cpp src/session/StreamSettings.cpp
    src/webrtc/SamsungSdp.cpp src/media/Av1Payload.cpp src/platform/StreamingProcessPolicy.cpp
    src/platform/NetworkPriority.cpp src/platform/SocketBufferPolicy.cpp)
target_include_directories(vg_core PUBLIC src)
target_link_libraries(vg_core PUBLIC vg_json OpenSSL::Crypto Threads::Threads)
if(WIN32)
    target_link_libraries(vg_core PRIVATE crypt32 advapi32 ws2_32)
elseif(UNIX AND NOT APPLE)
    target_sources(vg_core PRIVATE src/platform/LinuxProcessPolicy.cpp)
endif()

add_library(vg_media src/media/HevcSpsParser.cpp src/media/Av1SequenceHeader.cpp src/moonlight/MoonlightVideoProfile.cpp
    src/moonlight/MoonlightMediaBridge.cpp)
find_path(DAV1D_INCLUDE_DIR dav1d/dav1d.h REQUIRED)
find_library(DAV1D_LIBRARY NAMES dav1d REQUIRED)
target_include_directories(vg_media PRIVATE ${DAV1D_INCLUDE_DIR})
target_link_libraries(vg_media PRIVATE ${DAV1D_LIBRARY})
target_include_directories(vg_media PUBLIC src)
target_link_libraries(vg_media PUBLIC vg_core moonlight-common-c)

add_library(vg_input src/moonlight/input/MoonlightInputBridgeV2.cpp)
target_include_directories(vg_input PUBLIC src)
target_link_libraries(vg_input PUBLIC vg_core moonlight-common-c)

if(BUILD_TESTING)
    foreach(name IN ITEMS MediaFormats CorePolicies HostIdentity HostMac LogRedaction UiPreferences TvLabels ReleaseCheck HostText HostViewModel HostWindowLayout HostWindowStyle HostWindowController ThemePalette TvPairing
            DiagnosticsOff GatewayLifecycle GatewayProtocol MoonlightMediaBridge MoonlightInputBridgeV2
            ConfigurationRejection ConfigurationParity ControllerTuning Av1SequenceHeader GatewayServices VideoBufferOwnership ForwardingBackpressure HdrColorValidation StreamingProcessPolicy NetworkPriority SrtpProfiles)
        add_executable(${name}Test tests/${name}Test.cpp)
        target_link_libraries(${name}Test PRIVATE vg_core vg_media vg_input)
        add_test(NAME ${name} COMMAND ${name}Test)
        set_tests_properties(${name} PROPERTIES TIMEOUT 30)
    endforeach()
    add_test(NAME LicenseTexts COMMAND ${CMAKE_COMMAND} -DGATEWAY=${CMAKE_CURRENT_SOURCE_DIR} -P ${CMAKE_CURRENT_SOURCE_DIR}/tests/LicenseTexts.cmake)
endif()

if(BUILD_TESTING)
    target_include_directories(CorePoliciesTest PRIVATE third_party/libdatachannel/include)
    target_include_directories(VideoBufferOwnershipTest PRIVATE third_party/libdatachannel/include)
    target_compile_definitions(VideoBufferOwnershipTest PRIVATE RTC_STATIC)
    set(protocol_configuration_sources
        src/moonlight/control/MoonlightStreamConfiguration.cpp
        src/moonlight/control/SunshineLaunchQuery.cpp)
    target_sources(ConfigurationParityTest PRIVATE ${protocol_configuration_sources})
    add_executable(ProtocolBridgeProbe tests/ProtocolBridgeProbe.cpp ${protocol_configuration_sources})
    target_link_libraries(ProtocolBridgeProbe PRIVATE vg_core vg_media)
    # Exercise pure configuration helpers without linking their unused HTTP wrappers.
    foreach(target IN ITEMS ConfigurationParityTest ProtocolBridgeProbe)
        if(MSVC)
            target_compile_options(${target} PRIVATE /Gy)
            target_link_options(${target} PRIVATE /OPT:REF)
        else()
            target_compile_options(${target} PRIVATE -ffunction-sections -fdata-sections)
            target_link_options(${target} PRIVATE -Wl,--gc-sections)
        endif()
    endforeach()
endif()

if(BUILD_TESTING)
    add_executable(AudioLocalLossTest tests/AudioLocalLossTest.cpp tests/AudioStreamHarness.c)
    target_include_directories(AudioLocalLossTest PRIVATE third_party/moonlight-common-c/enet/include)
    target_compile_definitions(AudioLocalLossTest PRIVATE NDEBUG)
    target_link_libraries(AudioLocalLossTest PRIVATE vg_media)
    if(CMAKE_C_COMPILER_ID MATCHES "GNU|Clang")
        target_compile_options(AudioLocalLossTest PRIVATE -ffunction-sections -fdata-sections)
        target_link_options(AudioLocalLossTest PRIVATE -Wl,--gc-sections)
    endif()
    add_test(NAME AudioLocalLoss COMMAND AudioLocalLossTest)
    set_tests_properties(AudioLocalLoss PROPERTIES TIMEOUT 30)
endif()

set(vg_gateway_sources
    src/main.cpp
    src/gateway/ApplicationCatalog.cpp
    src/gateway/GatewaySession.cpp
    src/gateway/SessionMessages.cpp
    src/gateway/PeerSignaling.cpp
    src/gateway/SessionMedia.cpp
    src/H264AnnexBReader.cpp src/OpusFileReader.cpp)

# The Linux gateway: the same gateway program as the Windows one (src/main.cpp) with the desktop's own window, approval
# dialog and startup entry. Dependencies come from the system (curl, pugixml, dav1d, GTK 3) and from libdatachannel
# built as static libraries at the commit the Windows gateway uses (tools/linux/Dockerfile.host builds them into /opt).
option(VIBELIGHT_BUILD_LINUX_HOST "Build the Linux gateway program" OFF)
set(VIBELIGHT_LINUX_VERSION "5.0.2" CACHE STRING "Product version shown by the Linux gateway")
if(VIBELIGHT_BUILD_LINUX_HOST)
    if(NOT CMAKE_SYSTEM_NAME STREQUAL "Linux")
        message(FATAL_ERROR "The Linux gateway builds on Linux")
    endif()
    find_package(PkgConfig REQUIRED)
    pkg_check_modules(GTK3 REQUIRED IMPORTED_TARGET gtk+-3.0)
    pkg_check_modules(GLIB REQUIRED IMPORTED_TARGET glib-2.0)
    pkg_check_modules(PUGIXML REQUIRED IMPORTED_TARGET pugixml)
    find_package(CURL REQUIRED)
    find_package(LibDataChannel CONFIG REQUIRED)
    add_library(vg_webrtc src/webrtc/WebRtcMediaSender.cpp)
    target_link_libraries(vg_webrtc PUBLIC vg_core LibDataChannel::LibDataChannel)
    add_library(vg_host_control src/moonlight/HdrMetadata.cpp src/moonlight/control/SunshineLaunchQuery.cpp
        src/moonlight/control/MoonlightStreamConfiguration.cpp src/moonlight/control/MoonlightIdentity.cpp
        src/moonlight/control/MoonlightPairing.cpp src/moonlight/control/MoonlightSession.cpp
        src/moonlight/control/SunshineHttpClient.cpp src/platform/LinuxDisplayState.cpp src/platform/LinuxPlatformPolicy.cpp)
    target_link_libraries(vg_host_control PUBLIC vg_media vg_input CURL::libcurl PkgConfig::PUGIXML OpenSSL::SSL)
    add_executable(vibelight_gateway_linux ${vg_gateway_sources}
        src/gateway/LinuxEntry.cpp src/gateway/LinuxGatewayUi.cpp src/gateway/LinuxTvApproval.cpp
        src/gateway/LinuxStartupSettings.cpp src/gateway/LinuxMainLoop.cpp
        # Compiled into the executable itself: nothing references them directly (the linker's --wrap does).
        src/platform/WindowsUdpSendHook.cpp src/platform/SrtpProfileHook.cpp)
    target_compile_definitions(vibelight_gateway_linux PRIVATE VIBELIGHT_VERSION="${VIBELIGHT_LINUX_VERSION}"
        VIBELIGHT_RELEASE_REPOSITORY="samirmartins/vibelight-tizen" VIBELIGHT_CANDIDATE_LABEL="")
    target_link_libraries(vibelight_gateway_linux PRIVATE vg_host_control vg_webrtc PkgConfig::GTK3 Threads::Threads)
    target_link_options(vibelight_gateway_linux PRIVATE -Wl,--wrap=udp_sendto -Wl,--wrap=SSL_set_tlsext_use_srtp)
    if(BUILD_TESTING)
        add_executable(LinuxPlatformTest tests/LinuxPlatformTest.cpp
            src/gateway/LinuxStartupSettings.cpp src/gateway/LinuxMainLoop.cpp src/platform/LinuxPlatformPolicy.cpp)
        target_include_directories(LinuxPlatformTest PRIVATE src)
        target_link_libraries(LinuxPlatformTest PRIVATE vg_core PkgConfig::GLIB Threads::Threads)
        add_test(NAME LinuxPlatform COMMAND LinuxPlatformTest)
        set_tests_properties(LinuxPlatform PROPERTIES TIMEOUT 60)
    endif()
endif()

if(VIBELIGHT_BUILD_WINDOWS_HOST)
    if(NOT WIN32)
        message(FATAL_ERROR "The Linux host port is deferred; select a Windows toolchain")
    endif()
    enable_language(RC)
    if(VIBELIGHT_WINDOWS_SOURCES)
        execute_process(COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/windows/verify_sources.py" --sources "${VIBELIGHT_WINDOWS_SOURCES}"
            RESULT_VARIABLE windows_source_verification)
        if(NOT windows_source_verification EQUAL 0)
            message(FATAL_ERROR "Windows source integrity verification failed")
        endif()
        include("${CMAKE_CURRENT_SOURCE_DIR}/tools/windows/Dependencies.cmake")
        vibelight_add_windows_dependencies()
    else()
        find_package(CURL CONFIG REQUIRED)
        find_package(LibDataChannel CONFIG REQUIRED)
        find_package(pugixml CONFIG REQUIRED)
    endif()
    add_library(vg_webrtc src/webrtc/WebRtcMediaSender.cpp)
    target_link_libraries(vg_webrtc PUBLIC vg_core LibDataChannel::LibDataChannel)
    add_library(vg_host_control src/moonlight/HdrMetadata.cpp src/moonlight/control/SunshineLaunchQuery.cpp src/moonlight/control/MoonlightStreamConfiguration.cpp
        src/moonlight/control/MoonlightIdentity.cpp src/moonlight/control/MoonlightPairing.cpp
        src/moonlight/control/MoonlightSession.cpp src/moonlight/control/SunshineHttpClient.cpp
        src/platform/WindowsDisplayState.cpp src/platform/WindowsProcessPolicy.cpp
        src/platform/WindowsNetworkPriority.cpp)
    target_link_libraries(vg_host_control PUBLIC vg_media vg_input CURL::libcurl
        pugixml::pugixml OpenSSL::SSL advapi32 shell32 ole32 user32 ws2_32 winmm)
    add_library(vg_windows_startup src/gateway/WindowsStartupSettings.cpp)
    target_link_libraries(vg_windows_startup PUBLIC vg_core advapi32 user32)
    add_executable(vibelight_gateway WIN32 ${vg_gateway_sources}
        src/gateway/WindowsEntry.cpp src/gateway/WindowsTray.cpp resources/WindowsResources.rc
        src/gateway/WindowsUiStyle.cpp
        src/gateway/WindowsTvApproval.cpp
        src/gateway/WindowsGatewayUi.cpp
        src/gateway/WindowsServiceHost.cpp src/gateway/ServiceIpcServer.cpp src/gateway/ManagementIpcClient.cpp
        # Compiled into the executable itself: nothing references them directly (the linker's --wrap does), so they
        # would never be pulled out of a static library.
        src/platform/WindowsUdpSendHook.cpp src/platform/SrtpProfileHook.cpp)
    target_include_directories(vibelight_gateway PRIVATE resources)
    # The window shows the product version, and the opt-in release check needs the release channel.
    file(READ "${CMAKE_CURRENT_SOURCE_DIR}/../res/config.xml" vibelight_widget_config)
    string(REGEX MATCH "version=\"([0-9]+\\.[0-9]+\\.[0-9]+)\" viewmodes" vibelight_version_match "${vibelight_widget_config}")
    if(NOT CMAKE_MATCH_1)
        message(FATAL_ERROR "The product version could not be read from res/config.xml")
    endif()
    set(vibelight_version "${CMAKE_MATCH_1}")
    set(vibelight_repository "samirmartins/vibelight-tizen")
    set(vibelight_label "")
    target_compile_definitions(vibelight_gateway PRIVATE VIBELIGHT_VERSION="${vibelight_version}"
        VIBELIGHT_RELEASE_REPOSITORY="${vibelight_repository}" VIBELIGHT_CANDIDATE_LABEL="${vibelight_label}")
    target_link_libraries(vibelight_gateway PRIVATE vg_host_control vg_webrtc vg_windows_startup wtsapi32 gdi32 iphlpapi)
    if(MINGW)
        target_link_options(vibelight_gateway PRIVATE -municode
            # The media socket joins an audio/video flow through this hook; libjuice itself stays unmodified.
            -Wl,--wrap=udp_sendto
            # AES-128-GCM is offered first for SRTP (webrtc/SrtpProfiles.h); libdatachannel itself stays unmodified.
            -Wl,--wrap=SSL_set_tlsext_use_srtp)
    endif()
    if(BUILD_TESTING)
        add_executable(WebRtcMediaSenderTest tests/WebRtcMediaSenderTest.cpp)
        target_link_libraries(WebRtcMediaSenderTest PRIVATE vg_webrtc)
        add_test(NAME WebRtcMediaSender COMMAND WebRtcMediaSenderTest)
        set_tests_properties(WebRtcMediaSender PROPERTIES TIMEOUT 60)
    endif()
endif()

if(BUILD_TESTING AND TARGET vg_webrtc)
    add_executable(GatewaySessionTest tests/GatewaySessionTest.cpp src/gateway/GatewaySession.cpp)
    target_link_libraries(GatewaySessionTest PRIVATE vg_input vg_webrtc Threads::Threads)
    add_test(NAME GatewaySession COMMAND GatewaySessionTest)
    set_tests_properties(GatewaySession PROPERTIES TIMEOUT 10)
endif()

if(BUILD_TESTING)
    set(VIBELIGHT_RTC_TEST_SOURCES "" CACHE PATH "Verified offline dependency source root for native RTP tests")
    if(VIBELIGHT_BUILD_WINDOWS_HOST)
        set(retransmission_test_library LibDataChannel::LibDataChannel)
    elseif(VIBELIGHT_RTC_TEST_SOURCES)
        execute_process(COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/windows/verify_sources.py"
            --sources "${VIBELIGHT_RTC_TEST_SOURCES}" RESULT_VARIABLE rtp_source_verification)
        if(NOT rtp_source_verification EQUAL 0)
            message(FATAL_ERROR "RTP test dependency integrity verification failed")
        endif()
        set(rtc_test_source "${VIBELIGHT_RTC_TEST_SOURCES}/libdatachannel")
        add_library(vg_rtp_test_support STATIC
            "${rtc_test_source}/src/message.cpp" "${rtc_test_source}/src/mediahandler.cpp"
            "${rtc_test_source}/src/rtp.cpp" "${rtc_test_source}/src/rtcpnackresponder.cpp")
        target_include_directories(vg_rtp_test_support PUBLIC "${rtc_test_source}/include"
            PRIVATE "${rtc_test_source}/include/rtc" "${rtc_test_source}/deps/plog/include")
        target_compile_definitions(vg_rtp_test_support PUBLIC RTC_STATIC RTC_ENABLE_MEDIA=1)
        target_link_libraries(vg_rtp_test_support PUBLIC Threads::Threads)
        set(retransmission_test_library vg_rtp_test_support)
    endif()
    if(DEFINED retransmission_test_library)
        add_executable(VideoRetransmissionTest tests/VideoRetransmissionTest.cpp)
        target_include_directories(VideoRetransmissionTest PRIVATE src)
        target_link_libraries(VideoRetransmissionTest PRIVATE ${retransmission_test_library})
        add_test(NAME VideoRetransmission COMMAND VideoRetransmissionTest)
        set_tests_properties(VideoRetransmission PROPERTIES TIMEOUT 30)
    else()
        message(STATUS "VideoRetransmission requires VIBELIGHT_RTC_TEST_SOURCES or a Windows host test build")
    endif()
endif()

# Full native RTC transport is opt-in. Default native tests use only the
# existing small retransmission harness. No new product or network dependency.
option(VIBELIGHT_RTC_LOOPBACK_TEST "Build the Linux WebRTC transport test" OFF)
if(VIBELIGHT_RTC_LOOPBACK_TEST)
    if(NOT BUILD_TESTING OR NOT CMAKE_SYSTEM_NAME STREQUAL "Linux" OR NOT VIBELIGHT_RTC_TEST_SOURCES)
        message(FATAL_ERROR "RTC loopback requires Linux, BUILD_TESTING and verified RTC test sources")
    endif()
    function(add_loopback_rtc)
        set(NO_EXAMPLES ON)
        set(NO_TESTS ON)
        set(NO_WEBSOCKET ON)
        set(USE_NICE OFF)
        set(USE_SYSTEM_JUICE OFF)
        set(USE_SYSTEM_SRTP OFF)
        set(LIBSRTP_TEST_APPS OFF)
        set(BUILD_SHARED_LIBS OFF)
        set(sctp_build_programs OFF)
        set(sctp_werror OFF)
        add_subdirectory("${rtc_test_source}" "${CMAKE_BINARY_DIR}/loopback-rtc" EXCLUDE_FROM_ALL)
    endfunction()
    add_loopback_rtc()
    add_library(vg_loopback_media STATIC src/webrtc/WebRtcMediaSender.cpp)
    target_link_libraries(vg_loopback_media PUBLIC vg_core LibDataChannel::LibDataChannel)
    add_executable(WebRtcMediaSenderTest tests/WebRtcMediaSenderTest.cpp)
    target_link_libraries(WebRtcMediaSenderTest PRIVATE vg_loopback_media)
    add_test(NAME WebRtcMediaSender COMMAND WebRtcMediaSenderTest)
    add_executable(WebRtcMediaTracksTest tests/WebRtcMediaTracksTest.cpp)
    target_link_libraries(WebRtcMediaTracksTest PRIVATE vg_loopback_media)
    add_test(NAME WebRtcMediaTracks COMMAND WebRtcMediaTracksTest)
    # The loopback SRTP sessions also run with the product's SRTP profile order (AES-128-GCM first).
    add_executable(WebRtcTransportSendTest tests/WebRtcTransportSendTest.cpp src/platform/SrtpProfileHook.cpp)
    target_link_libraries(WebRtcTransportSendTest PRIVATE vg_loopback_media OpenSSL::SSL)
    target_link_options(WebRtcTransportSendTest PRIVATE -Wl,--wrap=sendto -Wl,--wrap=SSL_set_tlsext_use_srtp)
    add_test(NAME WebRtcTransportSend COMMAND WebRtcTransportSendTest)
    add_executable(BenchLinkTest tests/BenchLinkTest.cpp)
    target_include_directories(BenchLinkTest PRIVATE tests)
    target_link_libraries(BenchLinkTest PRIVATE vg_loopback_media)
    add_test(NAME BenchLink COMMAND BenchLinkTest)
    add_executable(SendTimingTest tests/SendTimingTest.cpp)
    target_include_directories(SendTimingTest PRIVATE tests)
    target_link_libraries(SendTimingTest PRIVATE vg_core)
    add_test(NAME SendTiming COMMAND SendTimingTest)
    set_tests_properties(WebRtcMediaSender WebRtcMediaTracks WebRtcTransportSend BenchLink SendTiming PROPERTIES TIMEOUT 30)
    # Manual loopback bench (test/playout-bench-browser.cjs); not a CTest case.
    add_executable(PlayoutBenchSender tests/PlayoutBenchSender.cpp
        src/H264AnnexBReader.cpp src/OpusFileReader.cpp)
    target_include_directories(PlayoutBenchSender PRIVATE src tests)
    target_link_libraries(PlayoutBenchSender PRIVATE vg_loopback_media)
endif()
