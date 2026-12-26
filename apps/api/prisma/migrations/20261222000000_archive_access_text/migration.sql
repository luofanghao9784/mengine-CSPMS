BEGIN;
ALTER TABLE document_files
  ADD COLUMN shared_party_ids uuid[] NOT NULL DEFAULT '{}',
  ADD COLUMN content_text text,
  DROP CONSTRAINT document_files_publication_check;
ALTER TABLE document_files ADD CONSTRAINT document_files_publication_check CHECK (
  (scope_kind='project' AND publication IN ('public','internal','specific')) OR
  (scope_kind='tenant' AND publication IN ('kb_normal','kb_internal','kb_public','kb_company'))
);
ALTER TABLE document_files ADD CONSTRAINT document_files_recipients_check CHECK (
  (publication='specific' AND cardinality(shared_party_ids) BETWEEN 1 AND 50)
  OR (publication<>'specific' AND cardinality(shared_party_ids)=0)
);
CREATE INDEX document_files_recipients ON document_files USING gin(shared_party_ids)
  WHERE publication='specific';
COMMIT;
