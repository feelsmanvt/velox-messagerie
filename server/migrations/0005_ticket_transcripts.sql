-- Transcripts des tickets fermés : copie figée de la conversation, publiée dans un salon choisi.
CREATE TABLE IF NOT EXISTS ticket_transcripts (
    id BIGSERIAL PRIMARY KEY,
    server_id BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    channel_name TEXT NOT NULL,
    owner_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
    closed_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
    report_id BIGINT REFERENCES reports(id) ON DELETE SET NULL,
    messages JSONB NOT NULL DEFAULT '[]'::jsonb,
    opened_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
