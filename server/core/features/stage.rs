//! Salons scène : la logique (orateurs, auditeurs, main levée) vit dans le module vocal
//! (`voice::stage_op`) et dans le SFU, qui ne relaie pas le son des auditeurs.

use axum::Router;

use crate::state::AppState;

pub fn routes() -> Router<AppState> {
    Router::new()
}
