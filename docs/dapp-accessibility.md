# DApp accessibility notes

Yield rates are realized historical observations, not promises. Wherever a
rate is shown, label the measurement window and provide a tooltip explaining
that it can change. Avoid presenting a historical rate as a fixed APY.

Amount controls must have a visible label, decimal input mode, an
`aria-invalid` state, and an `role="alert"` error region. Modals must keep
keyboard focus inside the dialog, close on Escape when no signing operation is
active, and return focus to the opening trigger. Dark-mode helper and muted text
must meet WCAG AA contrast against the actual background token.
