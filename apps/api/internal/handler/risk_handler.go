package handler

import (
	"context"
	"net/http"

	"github.com/google/uuid"

	"github.com/suncrestlabs/nester/apps/api/internal/services"
	"github.com/suncrestlabs/nester/apps/api/pkg/logger"
	"github.com/suncrestlabs/nester/apps/api/pkg/response"
)

type RiskServicer interface {
	Score(ctx context.Context, vaultID uuid.UUID) (*services.RiskScore, error)
	GetHistory(ctx context.Context, vaultID uuid.UUID, limit int) (*services.RiskScoreHistory, error)
	ScoreOnDemand(ctx context.Context, vaultID uuid.UUID) (*services.RiskScore, error)
}

type RiskHandler struct {
	riskService RiskServicer
	vaultOwner  VaultOwnershipChecker
}

func NewRiskHandler(riskService RiskServicer, vaultOwner VaultOwnershipChecker) *RiskHandler {
	return &RiskHandler{
		riskService: riskService,
		vaultOwner:  vaultOwner,
	}
}

func (h *RiskHandler) Register(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/vaults/{id}/risk", h.getVaultRisk)
	mux.HandleFunc("GET /api/v1/vaults/{id}/risk/history", h.getRiskHistory)
	mux.HandleFunc("POST /api/v1/vaults/{id}/risk/refresh", h.refreshRiskScore)
}

func (h *RiskHandler) getVaultRisk(w http.ResponseWriter, r *http.Request) {
	vaultID, ok := requireVaultOwner(w, r, h.vaultOwner)
	if !ok {
		return
	}

	riskScore, err := h.riskService.Score(r.Context(), vaultID)
	if err != nil {
		if err == services.ErrEmptyVault {
			response.WriteJSON(w, http.StatusBadRequest, response.ValidationErr(err.Error()))
			return
		}
		logger.FromContext(r.Context()).Error("failed to get vault risk", "error", err.Error(), "vault_id", vaultID)
		response.WriteJSON(w, http.StatusInternalServerError, response.Err(http.StatusInternalServerError, "INTERNAL_ERROR", "internal server error"))
		return
	}

	response.WriteJSON(w, http.StatusOK, response.OK(riskScore))
}

func (h *RiskHandler) getRiskHistory(w http.ResponseWriter, r *http.Request) {
	vaultID, ok := requireVaultOwner(w, r, h.vaultOwner)
	if !ok {
		return
	}

	limit, err := parseLimit(r, defaultRiskHistoryLimit, maxRiskHistoryLimit)
	if err != nil {
		writeLimitError(w, err)
		return
	}

	history, err := h.riskService.GetHistory(r.Context(), vaultID, limit)
	if err != nil {
		logger.FromContext(r.Context()).Error("failed to get risk history", "error", err.Error(), "vault_id", vaultID)
		response.WriteJSON(w, http.StatusInternalServerError, response.Err(http.StatusInternalServerError, "INTERNAL_ERROR", "internal server error"))
		return
	}

	response.WriteJSON(w, http.StatusOK, response.OK(history))
}

func (h *RiskHandler) refreshRiskScore(w http.ResponseWriter, r *http.Request) {
	vaultID, ok := requireVaultOwner(w, r, h.vaultOwner)
	if !ok {
		return
	}

	riskScore, err := h.riskService.ScoreOnDemand(r.Context(), vaultID)
	if err != nil {
		if err == services.ErrEmptyVault {
			response.WriteJSON(w, http.StatusBadRequest, response.ValidationErr(err.Error()))
			return
		}
		logger.FromContext(r.Context()).Error("failed to refresh risk score", "error", err.Error(), "vault_id", vaultID)
		response.WriteJSON(w, http.StatusInternalServerError, response.Err(http.StatusInternalServerError, "INTERNAL_ERROR", "internal server error"))
		return
	}

	response.WriteJSON(w, http.StatusOK, response.OK(riskScore))
}
