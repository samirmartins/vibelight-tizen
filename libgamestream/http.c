/*
 * This file is part of Moonlight Embedded.
 *
 * Copyright (C) 2015 Iwan Timmer
 *
 * Moonlight is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation; either version 3 of the License, or
 * (at your option) any later version.
 *
 * Moonlight is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with Moonlight; if not, see <http://www.gnu.org/licenses/>.
 */

#include "http.h"
#include "errors.h"

#include <string.h>
#include <sys/socket.h>
#include <curl/curl.h>

#include <openssl/ssl.h>
#include <openssl/x509v3.h>
#include <openssl/pem.h>

extern X509 *g_Cert;
extern EVP_PKEY *g_PrivateKey;

static size_t _write_curl(void *contents, size_t size, size_t nmemb, void *userp)
{
  size_t realsize = size * nmemb;
  PHTTP_DATA mem = (PHTTP_DATA)userp;
 
  char* resized = realloc(mem->memory, mem->size + realsize + 1);
  if(resized == NULL)
    return 0;
  mem->memory = resized;
 
  memcpy(&(mem->memory[mem->size]), contents, realsize);
  mem->size += realsize;
  mem->memory[mem->size] = 0;
 
  return realsize;
}

static CURLcode sslctx_function(CURL * curl, void * sslctx, void * parm)
{
    SSL_CTX* ctx = (SSL_CTX*)sslctx;
    
    if(!SSL_CTX_use_certificate(ctx, g_Cert))
        printf("SSL_CTX_use_certificate problem\n");
    
    if(!SSL_CTX_use_PrivateKey(ctx, g_PrivateKey))
        printf("Use Key failed\n");
    
    return CURLE_OK;
}

volatile int g_CancelHttpRequest = 0;

void http_cancel_request() {
  g_CancelHttpRequest = 1;
}

void http_reset_cancel() {
  g_CancelHttpRequest = 0;
}

static int _progress_callback(void *clientp, double dltotal, double dlnow, double ultotal, double ulnow) {
  if (clientp != NULL)
    return __atomic_load_n((const int*)clientp, __ATOMIC_RELAXED) != 0;
  if (g_CancelHttpRequest) {
    return 1;
  }
  return 0;
}

// One request: its curl handle plus what the IPv6 literal rewrite allocated.
struct _request {
  CURL* curl;
  char* rewritten_url;
  char* resolve_string;
  struct curl_slist* resolve_list;
};

static void _request_release(struct _request* r) {
  if (r->rewritten_url) free(r->rewritten_url);
  if (r->resolve_string) free(r->resolve_string);
  if (r->resolve_list) curl_slist_free_all(r->resolve_list);
  if (r->curl) curl_easy_cleanup(r->curl);
  memset(r, 0, sizeof(*r));
}

// The options every request uses (pinned key, bounded time, cancellation, IPv6 literals).
static int _request_setup(struct _request* r, const char* url, const char* ppkstr, PHTTP_DATA data,
                          int timeout_ms, const int* cancelled) {
  const char* real_url = url;
  memset(r, 0, sizeof(*r));
  r->curl = curl_easy_init();
  if (r->curl == NULL) return GS_OUT_OF_MEMORY;
  CURL* curl = r->curl;

  curl_easy_setopt(curl, CURLOPT_CAINFO, "/curl/ca-bundle.crt");
  curl_easy_setopt(curl, CURLOPT_WRITEFUNCTION, _write_curl);
  curl_easy_setopt(curl, CURLOPT_FAILONERROR, 1L);
  curl_easy_setopt(curl, CURLOPT_NOPROGRESS, 0L);
  curl_easy_setopt(curl, CURLOPT_PROGRESSFUNCTION, _progress_callback);
  curl_easy_setopt(curl, CURLOPT_PROGRESSDATA, cancelled);
  if (timeout_ms > 0) curl_easy_setopt(curl, CURLOPT_TIMEOUT_MS, (long)timeout_ms);
  curl_easy_setopt(curl, CURLOPT_SSL_CTX_FUNCTION, *sslctx_function);
  curl_easy_setopt(curl, CURLOPT_SSL_SESSIONID_CACHE, 0L);
  curl_easy_setopt(curl, CURLOPT_MAXCONNECTS, 0L);
  curl_easy_setopt(curl, CURLOPT_FRESH_CONNECT, 1L);
  curl_easy_setopt(curl, CURLOPT_FORBID_REUSE, 1L);
  curl_easy_setopt(curl, CURLOPT_CONNECTTIMEOUT, 3L);
  curl_easy_setopt(curl, CURLOPT_NOSIGNAL, 1L);
  curl_easy_setopt(curl, CURLOPT_SSL_ENABLE_ALPN, 0L);
  curl_easy_setopt(curl, CURLOPT_WRITEDATA, data);

  const char* bracket_start = strchr(url, '[');
  const char* bracket_end = strchr(url, ']');

  if (bracket_start != NULL && bracket_end != NULL && bracket_end > bracket_start) {
    int ipv6_len = bracket_end - bracket_start - 1;
    char ipv6_raw[128] = {0};
    if (ipv6_len < sizeof(ipv6_raw)) {
      strncpy(ipv6_raw, bracket_start + 1, ipv6_len);
    }
    
    const char* port_and_path = bracket_end + 1;
    
    int scheme_len = bracket_start - url;
    char scheme[32] = {0};
    if (scheme_len < sizeof(scheme)) {
      strncpy(scheme, url, scheme_len);
    }

    int port = 80;
    if (port_and_path[0] == ':') {
      port = atoi(port_and_path + 1);
    } else if (strncmp(scheme, "https://", 8) == 0) {
      port = 443;
    }

    const char* dummy_host = "moonlight-ipv6-host";
    r->rewritten_url = malloc(strlen(url) + strlen(dummy_host) + 1);
    if (r->rewritten_url == NULL) return GS_OUT_OF_MEMORY;
    sprintf(r->rewritten_url, "%s%s%s", scheme, dummy_host, port_and_path);

    r->resolve_string = malloc(strlen(dummy_host) + strlen(ipv6_raw) + 32);
    if (r->resolve_string == NULL) return GS_OUT_OF_MEMORY;
    sprintf(r->resolve_string, "%s:%d:%s", dummy_host, port, ipv6_raw);

    r->resolve_list = curl_slist_append(NULL, r->resolve_string);
    curl_easy_setopt(curl, CURLOPT_RESOLVE, r->resolve_list);
    
    real_url = r->rewritten_url;
  }

  curl_easy_setopt(curl, CURLOPT_URL, real_url);

  // Use the pinned certificate for HTTPS
  if (ppkstr != NULL) {
    curl_easy_setopt(curl, CURLOPT_SSL_VERIFYHOST, 0L);
    curl_easy_setopt(curl, CURLOPT_SSL_VERIFYPEER, 0L);
    curl_easy_setopt(curl, CURLOPT_PINNEDPUBLICKEY, ppkstr);
  }
  return GS_OK;
}

int http_request_bounded(const char* url, const char* ppkstr, PHTTP_DATA data,
                         int timeout_ms, const int* cancelled) {
  int ret;
  struct _request request;

  if (cancelled == NULL) http_reset_cancel();

  ret = _request_setup(&request, url, ppkstr, data, timeout_ms, cancelled);
  if (ret != GS_OK) goto cleanup;
  CURL *curl = request.curl;

  if (data->size > 0) {
    free(data->memory);
    data->memory = malloc(1);
    if(data->memory == NULL) {
      ret = GS_OUT_OF_MEMORY;
      goto cleanup;
    }

    data->size = 0;
    data->memory[0] = 0;
  }

  CURLcode res = curl_easy_perform(curl);

  // URLs may contain pairing secrets and private host identifiers.
  printf("CURL request -> %s\n", curl_easy_strerror(res));
  
  if (res == CURLE_SSL_PINNEDPUBKEYNOTMATCH) {
    ret = GS_CERT_MISMATCH;
  } else if (res != CURLE_OK) {
    ret = GS_FAILED;
  } else if (data->memory == NULL) {
    ret = GS_OUT_OF_MEMORY;
  } else {
    ret = GS_OK;
  }
  
cleanup:
  _request_release(&request);
  return ret;
}

// The same request to several addresses of one PC, all at once on this thread (curl multi): the first
// successful answer wins and the others are dropped. Fails when every address failed, the shared time
// ran out or the request was cancelled; GS_CERT_MISMATCH when no address answered and one presented
// another key. *winner is the index of the answering address, or -1.
// The TV's libcurl is built with blocking sockets: its own non-blocking setup does nothing, so a
// connection to an address that never answers would block every other address (and the connection
// limit) until the system gave up. The PC check opens its sockets non-blocking itself, so all the
// addresses really connect at once and each gives up at the 3 s connection limit.
// If the platform refuses a socket created non-blocking, an ordinary socket is used instead: the
// check is then as slow as before, but a PC that is on is still found.
static curl_socket_t _first_open_socket(void* clientp, curlsocktype purpose, struct curl_sockaddr* address) {
  (void)clientp; (void)purpose;
  curl_socket_t fd = socket(address->family, address->socktype | SOCK_NONBLOCK, address->protocol);
  if (fd == CURL_SOCKET_BAD) fd = socket(address->family, address->socktype, address->protocol);
  return fd;
}

static int _first_cancelled(const int* cancelled) {
  return cancelled != NULL ? __atomic_load_n(cancelled, __ATOMIC_RELAXED) != 0 : g_CancelHttpRequest;
}

int http_request_first(const char* const* urls, int count, int preferred, const char* ppkstr, PHTTP_DATA data,
                       int timeout_ms, const int* cancelled, int* winner) {
  int ret = GS_FAILED, mismatch = 0, found = -1, kept = -1, running = 0, pending_preferred, i;
  struct _request* requests = NULL;
  PHTTP_DATA* answers = NULL;
  CURLM* multi = NULL;

  if (winner != NULL) *winner = -1;
  if (urls == NULL || count <= 0 || data == NULL) return GS_FAILED;
  if (cancelled == NULL) http_reset_cancel();
  // The first `preferred` URLs are the local addresses. An answer from a later one (the PC's internet
  // address) is kept until every preferred URL has failed, so a local answer always wins.
  if (preferred <= 0 || preferred > count) preferred = count;
  pending_preferred = preferred;

  requests = calloc(count, sizeof(*requests));
  answers = calloc(count, sizeof(*answers));
  multi = curl_multi_init();
  if (requests == NULL || answers == NULL || multi == NULL) { ret = GS_OUT_OF_MEMORY; goto cleanup; }

  for (i = 0; i < count; i++) {
    answers[i] = http_create_data();
    if (answers[i] == NULL) { ret = GS_OUT_OF_MEMORY; goto cleanup; }
    if (_request_setup(&requests[i], urls[i], ppkstr, answers[i], timeout_ms, cancelled) != GS_OK) {
      ret = GS_OUT_OF_MEMORY; goto cleanup;
    }
    curl_easy_setopt(requests[i].curl, CURLOPT_OPENSOCKETFUNCTION, _first_open_socket);
    curl_multi_add_handle(multi, requests[i].curl);
  }

  running = count;
  while (found < 0) {
    if (curl_multi_perform(multi, &running) != CURLM_OK) break;
    CURLMsg* message;
    int left;
    while (found < 0 && (message = curl_multi_info_read(multi, &left)) != NULL) {
      if (message->msg != CURLMSG_DONE) continue;
      for (i = 0; i < count; i++) {
        if (requests[i].curl != message->easy_handle) continue;
        int answered = message->data.result == CURLE_OK && answers[i]->memory != NULL;
        if (!answered && message->data.result == CURLE_SSL_PINNEDPUBKEYNOTMATCH) mismatch = 1;
        if (i < preferred) {
          if (answered) found = i;
          else pending_preferred--;
        } else if (answered && kept < 0) {
          kept = i;
        }
        break;
      }
      // A cancel also ends the local transfers; it must not release the kept answer.
      if (found < 0 && kept >= 0 && pending_preferred == 0 && !_first_cancelled(cancelled)) found = kept;
    }
    if (found >= 0) break;
    if (_first_cancelled(cancelled)) break;
    // Every transfer ended (including at the deadline): a kept answer still counts.
    if (running == 0) { found = kept; break; }
    // Wake at least every 100 ms to notice a cancellation.
    curl_multi_wait(multi, NULL, 0, 100, NULL);
  }

  // URLs may contain pairing secrets and private host identifiers.
  printf("CURL first request -> %s of %d\n", found >= 0 ? "answered" : "no answer", count);

  if (found >= 0) {
    free(data->memory);
    data->memory = answers[found]->memory;
    data->size = answers[found]->size;
    answers[found]->memory = NULL;
    answers[found]->size = 0;
    if (winner != NULL) *winner = found;
    ret = GS_OK;
  } else {
    ret = mismatch ? GS_CERT_MISMATCH : GS_FAILED;
  }

cleanup:
  for (i = 0; requests != NULL && i < count; i++) {
    if (multi != NULL && requests[i].curl != NULL) curl_multi_remove_handle(multi, requests[i].curl);
    _request_release(&requests[i]);
  }
  for (i = 0; answers != NULL && i < count; i++) http_free_data(answers[i]);
  if (multi != NULL) curl_multi_cleanup(multi);
  free(requests);
  free(answers);
  return ret;
}

int http_request(const char* url, const char* ppkstr, PHTTP_DATA data) {
  return http_request_bounded(url, ppkstr, data, 0, NULL);
}

PHTTP_DATA http_create_data() {
  PHTTP_DATA data = malloc(sizeof(HTTP_DATA));
  if (data == NULL)
    return NULL;

  data->memory = malloc(1);
  if(data->memory == NULL) {
    free(data);
    return NULL;
  }
  data->size = 0;
  data->memory[0] = 0;

  return data;
}

void http_free_data(PHTTP_DATA data) {
  if (data != NULL) {
    if (data->memory != NULL)
      free(data->memory);

    free(data);
  }
}
