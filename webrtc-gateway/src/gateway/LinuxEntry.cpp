// The Linux program: the gateway's own entry (main.cpp's vibelightGatewayMain) behind a GTK session.
#include <gtk/gtk.h>

int vibelightGatewayMain(int argc, char** argv);

int main(int argc, char** argv)
{
    // The window and the approval dialog need a display; a command-line use (pairing, migration, console) does not.
    gtk_init_check(&argc, &argv);
    return vibelightGatewayMain(argc, argv);
}
