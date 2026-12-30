-- Boîte à idées publique, feuille de route et signalement de bugs.
CREATE TABLE ideas (
    id BIGSERIAL PRIMARY KEY,
    author_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    -- pending : attend l'équipe ; open : visible ; planned, doing, done : feuille de route ; refused.
    state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'open', 'planned', 'doing', 'done', 'refused')),
    reason TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    done_at TIMESTAMPTZ
);
CREATE INDEX ideas_state ON ideas (state, id DESC);
CREATE INDEX ideas_author ON ideas (author_id);

CREATE TABLE idea_votes (
    idea_id BIGINT NOT NULL REFERENCES ideas(id) ON DELETE CASCADE,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (idea_id, user_id)
);
CREATE INDEX idea_votes_user ON idea_votes (user_id);

CREATE TABLE idea_comments (
    id BIGSERIAL PRIMARY KEY,
    idea_id BIGINT NOT NULL REFERENCES ideas(id) ON DELETE CASCADE,
    author_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    content TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idea_comments_idea ON idea_comments (idea_id, id);
CREATE INDEX idea_comments_author ON idea_comments (author_id);

CREATE TABLE bug_reports (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT REFERENCES users(id) ON DELETE CASCADE,
    what TEXT NOT NULL,
    how TEXT NOT NULL DEFAULT '',
    -- Version et appareil, seulement si la personne a accepté.
    device TEXT NOT NULL DEFAULT '',
    -- Capture gardée hors des fichiers publics, effacée avec le signalement.
    file UUID,
    mime TEXT,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    closed_at TIMESTAMPTZ
);
CREATE INDEX bug_reports_status ON bug_reports (status, id DESC);
