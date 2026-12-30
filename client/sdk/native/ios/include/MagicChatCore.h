#pragma once
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif
int64_t dbsdk_open(const char *path);
char *dbsdk_dispatch(int64_t key, const char *input);
void dbsdk_free(char *result);
void dbsdk_close(int64_t key);
#ifdef __cplusplus
}
#endif
