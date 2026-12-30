package handler

import (
	"context"
	"errors"
	"net/http"

	"github.com/google/uuid"

	"github.com/suncrestlabs/nester/apps/api/internal/auth"
	vaultdom "github.com/suncrestlabs/nester/apps/api/internal/domain/vault"
	"github.com/suncrestlabs/nester/apps/api/pkg/logger"
	"github.com/suncrestlabs/nester/apps/api/pkg/response"
)

// VaultOwnershipChecker lets handlers verify vault ownership without
// depending on the full vault service.
type VaultOwnershipChecker interface {
	// OwnerIDForVault returns the uuid.UUID owner of the given vault, or
	// vaultdom.ErrVaultNotFound when the vault does not exist.
	OwnerIDForVault(ctx context.Context, vaultID uuid.UUID) (uuid.UUID, error)
}

// vaultGetterForOwnership is the minimal repo surface we need.
type vaultGetterForOwnership interface {
	GetVault(ctx context.Context, id uuid.UUID) (vaultdom.Vault, error)
}

// VaultOwnerAdapter wraps any type that can GetVault and exposes OwnerIDForVault.
type VaultOwnerAdapter struct{ repo vaultGetterForOwnership }

func NewVaultOwnerAdapter(repo vaultGetterForOwnership) *VaultOwnerAdapter {
	return &VaultOwnerAdapter{repo: repo}
}

func (a *VaultOwnerAdapter) OwnerIDForVault(ctx context.Context, vaultID uuid.UUID) (uuid.UUID, error) {
	v, err := a.repo.GetVault(ctx, vaultID)
	if err != nil {
		return uuid.Nil, err
	}
	return v.UserID, nil
}

// requireVaultOwner parses the {id} path parameter, authenticates the caller,
// and verifies the caller owns the vault. Non-owners and missing vaults both
// receive 404 to avoid leaking vault existence.
func requireVaultOwner(w http.ResponseWriter, r *http.Request, vaultOwner VaultOwnershipChecker) (uuid.UUID, bool) {
	vaultID, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		response.WriteJSON(w, http.StatusBadRequest, response.ValidationErr("vault id must be a valid UUID"))
		return uuid.Nil, false
	}

	user, ok := auth.GetUserFromContext(r.Context())
	if !ok {
		response.WriteJSON(w, http.StatusUnauthorized, response.Err(http.StatusUnauthorized, "UNAUTHORIZED", "authentication required"))
		return uuid.Nil, false
	}
	userID, err := uuid.Parse(user.ID)
	if err != nil {
		response.WriteJSON(w, http.StatusUnauthorized, response.Err(http.StatusUnauthorized, "UNAUTHORIZED", "invalid user identity"))
		return uuid.Nil, false
	}

	if vaultOwner == nil {
		response.WriteJSON(w, http.StatusNotFound, response.Err(http.StatusNotFound, "NOT_FOUND", "vault not found"))
		return uuid.Nil, false
	}

	ownerID, err := vaultOwner.OwnerIDForVault(r.Context(), vaultID)
	if err != nil {
		if errors.Is(err, vaultdom.ErrVaultNotFound) {
			response.WriteJSON(w, http.StatusNotFound, response.Err(http.StatusNotFound, "NOT_FOUND", "vault not found"))
			return uuid.Nil, false
		}
		logger.FromContext(r.Context()).Error("failed to verify vault ownership", "error", err, "vault_id", vaultID)
		response.WriteJSON(w, http.StatusInternalServerError, response.Err(http.StatusInternalServerError, "INTERNAL_ERROR", "internal server error"))
		return uuid.Nil, false
	}
	if ownerID != userID {
		response.WriteJSON(w, http.StatusNotFound, response.Err(http.StatusNotFound, "NOT_FOUND", "vault not found"))
		return uuid.Nil, false
	}

	return vaultID, true
}
