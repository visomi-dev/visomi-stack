#ifndef VISOMI_VAULT_ABI_H
#define VISOMI_VAULT_ABI_H

#include <stdint.h>
#include <stdlib.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct VaultResult {
    void *data;
    size_t len;
    char *error;
} VaultResult;

/* A handle is an integer owned by the caller. Close it exactly once. */
uintptr_t VaultNew(void);
int VaultClose(uintptr_t handle);

/*
 * Inputs must remain readable for the duration of this call. Output must be
 * writable and empty. On success data is a length-delimited byte span. On
 * failure error is a NUL-terminated stable code. Release both with VaultFree.
 */
void VaultInvoke(uintptr_t handle, char *operation, size_t operationLen,
                 void *input, size_t inputLen, VaultResult *output);
void VaultFree(VaultResult *output);

#ifdef __cplusplus
}
#endif

#endif
