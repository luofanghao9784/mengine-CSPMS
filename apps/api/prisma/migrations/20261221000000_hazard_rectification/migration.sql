BEGIN;

ALTER TABLE hazard_attachments DROP CONSTRAINT hazard_attachments_upload_item_check;
ALTER TABLE hazard_attachments ADD CONSTRAINT hazard_attachments_upload_item_check CHECK (
  upload_item IN ('construction_plan','supervision_implementation_rules','supervision_review_comments',
    'super_danger_review_conclusion','expert_review','owner_review','briefing','conclusion_of_the_critical_review')
);
ALTER TABLE hazard_projects
  ADD COLUMN closed_at timestamptz,
  ADD COLUMN closed_by uuid REFERENCES users(id),
  ADD COLUMN close_note text,
  ADD COLUMN close_document_id uuid REFERENCES document_files(id) ON DELETE SET NULL;

CREATE TABLE hazard_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  project_id uuid NOT NULL,
  hazard_id uuid NOT NULL,
  actor_id uuid NOT NULL REFERENCES users(id),
  description text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id,project_id,hazard_id) REFERENCES hazard_projects(tenant_id,project_id,id) ON DELETE CASCADE
);
CREATE INDEX hazard_actions_history ON hazard_actions(tenant_id,project_id,hazard_id,created_at);

ALTER TABLE project_events
  ADD COLUMN contractor_id uuid REFERENCES parties(id),
  ADD COLUMN assigned_by uuid REFERENCES users(id),
  ADD COLUMN assigned_at timestamptz,
  ADD COLUMN hazard_id uuid,
  ADD CONSTRAINT event_hazard_fk FOREIGN KEY (tenant_id, project_id, hazard_id)
    REFERENCES hazard_projects(tenant_id,project_id,id);
UPDATE project_events e SET hazard_id=h.id
FROM notice_contact_forms f
JOIN daily_records d ON d.tenant_id=f.tenant_id AND d.project_id=f.project_id AND d.id=f.daily_record_id
JOIN hazard_projects h ON h.tenant_id=d.tenant_id AND h.project_id=d.project_id AND h.id::text=d.content->>'hazardId'
WHERE e.tenant_id=f.tenant_id AND e.project_id=f.project_id AND e.source_id=f.id AND d.sub_type='hazard';

CREATE INDEX event_contractor_deadline ON project_events(tenant_id,project_id,contractor_id,due_at)
  WHERE contractor_id IS NOT NULL;
CREATE UNIQUE INDEX event_project_id_key ON project_events(tenant_id,project_id,id);
CREATE TABLE rectification_replies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  project_id uuid NOT NULL,
  event_id uuid NOT NULL,
  contractor_id uuid NOT NULL REFERENCES parties(id),
  replied_by uuid NOT NULL REFERENCES users(id),
  replied_at timestamptz NOT NULL DEFAULT now(),
  content text NOT NULL CHECK (char_length(content) BETWEEN 1 AND 2000),
  review_id uuid UNIQUE REFERENCES project_event_records(id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id,project_id,event_id) REFERENCES project_events(tenant_id,project_id,id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX rectification_pending_review ON rectification_replies(event_id) WHERE review_id IS NULL;
CREATE INDEX rectification_history ON rectification_replies(tenant_id,project_id,event_id,replied_at);

COMMIT;
