// The Linux program: the gateway's own entry (main.cpp's vibelightGatewayMain) behind a GTK session.
#include "gateway/LinuxMainLoop.h"

#include <gtk/gtk.h>

#include <cstring>

int vibelightGatewayMain(int argc, char** argv);

int main(int argc, char** argv)
{
    // The window and the approval dialog need a display; a command-line use (pairing, migration, console) does not.
    const bool display = gtk_init_check(&argc, &argv);
    bool managed = false;
    for (int index = 1; index < argc; ++index) managed = managed || std::strcmp(argv[index], "--manage") == 0;
    // --manage runs the window loop itself. Every other mode that can ask the owner (--pair-tv) gets a served loop, or its
    // approval window would never be drawn or answered.
    if (display && !managed) return gateway::runWithMainLoop([&] { return vibelightGatewayMain(argc, argv); });
    return vibelightGatewayMain(argc, argv);
}
