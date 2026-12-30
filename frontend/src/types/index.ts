export interface RoleSummary {
  id: string;
  code: string;
  name: string;
  description: string;
  permissions: string[];
}

export interface UserSummary {
  id: string;
  email: string;
  full_name: string;
  badge_number?: string | null;
  facility: string;
  is_active: boolean;
  last_login_at?: string | null;
  created_at: string;
  role: RoleSummary;
}

export interface AudioSource {
  id: string;
  code: string;
  name: string;
  source_type: string;
  facility_zone: string;
  adapter_type: string;
  endpoint_uri?: string | null;
  authorisation_ref: string;
  is_authorised: boolean;
  is_active: boolean;
  health_status: string;
  last_heartbeat_at?: string | null;
  created_at: string;
}

export interface TranscriptSegment {
  id: string;
  recording_id?: string | null;
  live_session_id?: string | null;
  segment_index: number;
  start_time_sec: number;
  end_time_sec: number;
  speaker_label: string;
  speaker_uncertainty?: boolean;
  language_code: string;
  language_label: string;
  source_language_code?: string | null;
  text_mode?: string;
  text: string;
  translated_text?: string | null;
  asr_confidence?: number | null;
  is_flagged: boolean;
  created_at: string;
}

export interface Detection {
  id: string;
  recording_id?: string | null;
  live_session_id?: string | null;
  segment_id?: string | null;
  category_code: string;
  category_name: string;
  priority: string;
  context_classification: string;
  transcript_excerpt: string;
  surrounding_context?: string;
  english_translation?: string | null;
  start_time_sec: number;
  end_time_sec: number;
  language_code: string;
  confidence?: number | null;
  evidence_strength?: string;
  explanation: string;
  matched_signals: string[];
  model_name: string;
  config_version: number;
  review_status: string;
  created_at: string;
}

export interface EvidenceNote {
  id: string;
  recording_id: string;
  author_name: string;
  note: string;
  created_at: string;
}

export interface Recording {
  id: string;
  reference_code: string;
  title: string;
  original_filename: string;
  content_type: string;
  file_size_bytes: number;
  duration_seconds: number;
  sample_rate?: number | null;
  channels?: number | null;
  integrity_hash_sha256: string;
  facility_zone: string;
  source_id?: string | null;
  prisoner_id?: string | null;
  prisoner_code?: string | null;
  prisoner_name?: string | null;
  visitor_id?: string | null;
  visitor_code?: string | null;
  visitor_name?: string | null;
  assignment_id?: string | null;
  participant_label: string;
  consent_status: string;
  processing_status: string;
  processing_progress?: number;
  processing_stage?: string;
  processing_note: string;
  review_status?: string;
  asr_engine_used?: string | null;
  detected_languages: string[];
  waveform_peaks: number[];
  retention_days: number;
  recorded_at?: string | null;
  created_at: string;
  analyzed_at?: string | null;
  has_audio_file: boolean;
  detection_count: number;
  segment_count: number;
}

export interface RecordingDetail extends Recording {
  segments: TranscriptSegment[];
  detections: Detection[];
  evidence_notes: EvidenceNote[];
}

export interface HistoryItem {
  timestamp: string;
  officer_id?: string;
  actor: string;
  decision?: string;
  action: string;
  reason?: string;
  note: string;
}

export interface AlertItem {
  id: string;
  alert_code: string;
  detection_id: string;
  recording_id?: string | null;
  live_session_id?: string | null;
  conversation_id?: string | null;
  call_id?: string | null;
  audio_recording_id?: string | null;
  category_code: string;
  category_name: string;
  priority: string;
  status: string;
  summary: string;
  excerpt: string;
  ai_explanation?: string;
  surrounding_context?: string;
  surrounding_segments?: {
    id: string;
    speaker_label: string;
    start_time_sec: number;
    end_time_sec: number;
    text: string;
    is_target?: boolean;
  }[];
  timestamp_sec: number;
  assigned_to_id?: string | null;
  assigned_to_name?: string | null;
  officer_remarks: string;
  history: HistoryItem[];
  acknowledged_at?: string | null;
  resolved_at?: string | null;
  created_at: string;
}

export interface IncidentItem {
  id: string;
  reference_code: string;
  alert_id?: string | null;
  detection_id?: string | null;
  recording_id?: string | null;
  live_session_id?: string | null;
  category_code: string;
  category_name: string;
  priority: string;
  status: string;
  title: string;
  transcript_excerpt: string;
  start_time_sec: number;
  end_time_sec: number;
  detection_metadata: Record<string, unknown>;
  assigned_to_id?: string | null;
  assigned_to_name?: string | null;
  officer_remarks: string;
  escalated_by_id?: string | null;
  escalated_by_name?: string | null;
  escalated_at?: string | null;
  escalation_note?: string;
  closure_approved_by_id?: string | null;
  closure_approved_by_name?: string | null;
  closure_approved_at?: string | null;
  closure_note?: string;
  review_history: HistoryItem[];
  is_auto_generated: boolean;
  created_at: string;
  updated_at: string;
}

export interface DetectionCategory {
  id: string;
  code: string;
  name: string;
  description: string;
  default_priority: string;
  auto_incident_enabled: boolean;
  is_enabled: boolean;
  sort_order: number;
}

export interface DetectionRule {
  id: string;
  category_code: string;
  language_code: string;
  phrase: string;
  rule_type: string;
  weight: number;
  requires_context: boolean;
  is_enabled: boolean;
  approval_status?: string;
  proposed_by_id?: string | null;
  reviewed_by_id?: string | null;
  proposal_note?: string;
  version: number;
  updated_at: string;
}

export interface AuditLogItem {
  id: string;
  actor_email: string;
  actor_role: string;
  action: string;
  resource_type: string;
  resource_id?: string | null;
  details: Record<string, unknown>;
  ip_address?: string | null;
  created_at: string;
}

export interface LiveSession {
  id: string;
  session_code: string;
  source_id?: string | null;
  status: string;
  consent_confirmed: boolean;
  notes: string;
  duration_seconds: number;
  chunks_received: number;
  bytes_received: number;
  started_at: string;
  ended_at?: string | null;
}

