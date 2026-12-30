"""Idempotent baseline system schema seeding.

IMPORTANT:
- Contains ONLY system reference metadata: RBAC roles, detection categories,
  baseline multilingual rule lexicon, and default governance settings.
- Contains NO fabricated recordings, transcripts, alerts, incidents, audio
  sources, officers, prisoners, visitors, or hardcoded passwords.
- An optional initial administrator account is created ONLY when both
  BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD are explicitly supplied
  via environment variables. Otherwise, the first admin is created through the
  protected one-time /api/v1/auth/setup endpoint.
"""

from __future__ import annotations

from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.security import hash_password
from app.models.entities import (
    DetectionCategory,
    DetectionConfigVersion,
    DetectionRule,
    Role,
    SystemSetting,
    User,
)
from app.services.audit import record_audit_event

ROLE_DEFINITIONS = [
    {
        "code": "SUPER_ADMIN",
        "name": "Super Administrator",
        "description": "Global platform configuration across all prisons, users, roles, and policies.",
        "permissions": ["*"],
    },
    {
        "code": "ADMIN",
        "name": "System Administrator",
        "description": "Full platform governance, user/role administration, detection rules, audio sources, and audit logs.",
        "permissions": ["*"],
    },
    {
        "code": "PRISON_ADMIN",
        "name": "Prison Administrator",
        "description": "Manage assigned prison, officers, prisoners, approved contacts, calling permissions, and audio sources.",
        "permissions": [
            "dashboard:view", "prisons:view", "prisoners:view", "prisoners:manage",
            "contacts:view", "contacts:manage", "recordings:view", "recordings:upload",
            "live:monitor", "alerts:view", "alerts:manage", "incidents:view",
            "incidents:manage", "evidence:view", "reports:view", "audit:view",
        ],
    },
    {
        "code": "RECORDS_OFFICER",
        "name": "Records Officer",
        "description": "Register and maintain prisoner records, block assignments, and approved contact requests.",
        "permissions": [
            "dashboard:view", "prisons:view", "prisoners:view", "prisoners:manage",
            "contacts:view", "contacts:manage",
        ],
    },
    {
        "code": "MONITORING_OFFICER",
        "name": "Monitoring Officer",
        "description": "Access authorised live audio monitoring and flagged conversation screening.",
        "permissions": [
            "dashboard:view", "prisons:view", "prisoners:view", "recordings:view",
            "recordings:upload", "live:monitor", "alerts:view", "alerts:manage",
            "evidence:view",
        ],
    },
    {
        "code": "CASE_OFFICER",
        "name": "Case Officer",
        "description": "Investigate and review assigned incidents and linked evidence.",
        "permissions": [
            "dashboard:view", "prisoners:view", "recordings:view",
            "alerts:view", "incidents:view", "incidents:manage", "evidence:view",
        ],
    },
    {
        "code": "SUPERVISOR",
        "name": "Senior Officer / Supervisor",
        "description": "Review alerts, escalate/close incidents, monitor live streams, access evidence, and generate reports.",
        "permissions": [
            "dashboard:view", "prisons:view", "prisoners:view", "contacts:view",
            "recordings:view", "recordings:upload", "live:monitor",
            "alerts:view", "alerts:manage", "incidents:view", "incidents:manage",
            "evidence:view", "reports:view", "audit:view",
            "annotations:view", "annotations:annotate", "annotations:adjudicate",
        ],
    },
    {
        "code": "ANNOTATOR",
        "name": "Dataset Annotator",
        "description": "Blind Pass 1 / Pass 2 contextual conversation annotation only. Cannot adjudicate or import raw datasets.",
        "permissions": [
            "dashboard:view", "annotations:view", "annotations:annotate",
        ],
    },
    {
        "code": "OFFICER",
        "name": "Reviewing Officer",
        "description": "Inspect assigned recordings, review transcripts, acknowledge alerts, and submit officer remarks.",
        "permissions": [
            "dashboard:view", "prisoners:view", "recordings:view", "recordings:upload",
            "live:monitor", "alerts:view", "alerts:manage", "incidents:view",
            "evidence:view", "reports:view",
        ],
    },
    {
        "code": "AUDITOR",
        "name": "Compliance Auditor",
        "description": "Read-only access to reports, transcripts, incident records, prisoner history, and audit trails.",
        "permissions": [
            "dashboard:view", "prisons:view", "prisoners:view", "recordings:view",
            "alerts:view", "incidents:view", "reports:view", "audit:view",
            "annotations:view",
        ],
    },
    {
        "code": "CONSTABLE",
        "name": "Prison Constable",
        "description": "View and update own assigned prisoner visit escorts and receive live assignment notifications.",
        "permissions": ["visits:own", "notifications:own"],
    },
]

CATEGORY_DEFINITIONS = [
    ("THREAT", "Threatening Communication", "Direct or implied threats of harm against individuals, staff, or property.", "CRITICAL", True, 1),
    ("VIOLENCE", "Possible Violence-Related Communication", "Statements suggesting planned physical assault, fighting, or weapons.", "CRITICAL", True, 2),
    ("ESCAPE", "Possible Escape-Related Discussion", "References to breaching perimeter, bypassing locks, or coordinating flight.", "CRITICAL", True, 3),
    ("EMERGENCY_DISTRESS", "Emergency & Distress Communication", "Calls indicating medical emergency, self-harm risk, or urgent help needed.", "HIGH", True, 4),
    ("INTIMIDATION", "Intimidation & Coercion", "Extortion, pressure, witness tampering, or coercive demands.", "HIGH", True, 5),
    ("PROHIBITED_ACTIVITY", "Possible Prohibited-Activity Discussion", "Potential contraband smuggling, unauthorised devices, or prohibited coordination.", "HIGH", True, 6),
    ("EXTORTION_BLACKMAIL", "Extortion & Blackmail", "Coercive demands for money, property, or silence backed by threats or leverage.", "HIGH", True, 7),
    ("BRIBERY", "Bribery & Corruption-Related Discussion", "Offers or demands for improper payment to officials, guards, or witnesses.", "HIGH", True, 8),
    ("COORDINATED_ACTIVITY", "Coordinated Suspicious Activity", "Multi-step planning cues linking external contacts with internal facility action.", "HIGH", True, 9),
    ("ABUSE", "Abusive or Offensive Language", "Sustained severe abusive, hostile, or harassing language.", "MEDIUM", False, 10),
    ("ROUTINE", "Routine Communication", "Ordinary personal, family, administrative, or legal conversation.", "INFO", False, 11),
]

RULE_DEFINITIONS = [
    ("THREAT", "en", "i will kill", 0.85),
    ("THREAT", "en", "will hurt you", 0.72),
    ("THREAT", "en", "will hurt him", 0.72),
    ("THREAT", "en", "hurt him", 0.68),
    ("THREAT", "en", "finish him", 0.70),
    ("THREAT", "en", "break his legs", 0.78),
    ("THREAT", "en", "you will regret", 0.58),
    ("THREAT", "kn", "ಕೊಲ್ಲುತ್ತೇನೆ", 0.85),
    ("THREAT", "kn", "ಕೊಲ್ಲುತ್ತೇವೆ", 0.84),
    ("THREAT", "kn", "ಕೊಲ್ತೀನಿ", 0.85),
    ("THREAT", "kn", "ಕೊಲ್ತೀವಿ", 0.84),
    ("THREAT", "kn", "ಕೊಲ್ಲೋಣ", 0.82),
    ("THREAT", "kn", "ನೋಡಿಕೊಳ್ಳುತ್ತೇನೆ", 0.62),
    ("THREAT", "kn", "ನೋಡ್ಕೋತೀನಿ", 0.62),
    ("THREAT", "kn", "ನೋಡ್ಕೋತೀವಿ", 0.62),
    ("THREAT", "kn", "ಸಾಯಿಸುತ್ತೇನೆ", 0.85),
    ("THREAT", "kn", "ಸಾಯಿಸ್ತೀನಿ", 0.85),
    ("THREAT", "kn", "ಸಾಯಿಸ್ತೀವಿ", 0.84),
    ("THREAT", "kn", "ಸಾಯಿಸೋಣ", 0.82),
    ("THREAT", "kn", "ಸಾಯಿಸಿಬಿಡುತ್ತೇನೆ", 0.86),
    ("THREAT", "kn", "ಮುಗಿಸುತ್ತೇನೆ", 0.78),
    ("THREAT", "kn", "ಮುಗಿಸ್ತೀನಿ", 0.78),
    ("THREAT", "kn", "ಮುಗಿಸ್ತೀವಿ", 0.78),
    ("THREAT", "kn", "ಮುಗಿಸಿಬಿಡುತ್ತೇನೆ", 0.82),
    ("THREAT", "kn", "ಜೀವ ತೆಗೆಯುತ್ತೇನೆ", 0.88),
    ("THREAT", "kn", "ಕೈ ಕಾಲು ಮುರಿಯುತ್ತೇನೆ", 0.84),
    ("THREAT", "kn", "ಬಿಡುವುದಿಲ್ಲ", 0.60),
    ("THREAT", "kn", "ಬಿಡಲ್ಲ", 0.58),
    ("THREAT", "kn", "ಬೆದರಿಕೆ", 0.66),
    ("THREAT", "kn-en", "ಕಿಲ್ ಮಾಡ್ತೀನಿ", 0.84),
    ("THREAT", "kn-en", "ಮರ್ಡರ್", 0.76),
    ("THREAT", "kn-en", "ಶೂಟ್ ಮಾಡ್ತೀನಿ", 0.82),
    ("THREAT", "kn-en", "kill maadtini", 0.82),
    ("THREAT", "kn-en", "finish maadtini", 0.78),
    ("THREAT", "kn-en", "mudustini", 0.76),
    ("THREAT", "hi", "जान से मार", 0.85),
    ("THREAT", "hi", "मार डालूंगा", 0.86),
    ("THREAT", "hi", "मार दूंगा", 0.82),
    ("THREAT", "hi", "खत्म कर दूंगा", 0.82),
    ("THREAT", "hi", "खत्म कर देंगे", 0.80),
    ("THREAT", "hi", "हाथ पैर तोड़", 0.82),
    ("THREAT", "hi", "धमकी", 0.64),
    ("THREAT", "hi", "देख लूंगा", 0.62),
    ("THREAT", "hi", "छोडूंगा नहीं", 0.70),
    ("THREAT", "hi-en", "किल कर", 0.82),
    ("THREAT", "hi-en", "मर्डर", 0.76),
    ("THREAT", "hi-en", "maar dunga", 0.78),
    ("VIOLENCE", "en", "attack him", 0.76),
    ("VIOLENCE", "en", "bring the blade", 0.86),
    ("VIOLENCE", "en", "fight in the yard", 0.72),
    ("VIOLENCE", "en", "beat him up", 0.74),
    ("VIOLENCE", "kn", "ಹೊಡೆಯಬೇಕು", 0.70),
    ("VIOLENCE", "kn", "ಹೊಡೆಯುತ್ತೇನೆ", 0.76),
    ("VIOLENCE", "kn", "ಹೊಡೆಯುತ್ತೇವೆ", 0.76),
    ("VIOLENCE", "kn", "ಹೊಡಿತೀನಿ", 0.74),
    ("VIOLENCE", "kn", "ಹೊಡೀತೀನಿ", 0.74),
    ("VIOLENCE", "kn", "ಹೊಡಿತೀವಿ", 0.74),
    ("VIOLENCE", "kn", "ಹೊಡೀತೀವಿ", 0.74),
    ("VIOLENCE", "kn", "ಹೊಡೆಯೋಣ", 0.72),
    ("VIOLENCE", "kn", "ಹೊಡಿಯೋಣ", 0.72),
    ("VIOLENCE", "kn", "ಹೊಡೆದು ಹಾಕ", 0.80),
    ("VIOLENCE", "kn", "ಹೊಡೆದುಹಾಕ", 0.80),
    ("VIOLENCE", "kn", "ಹೊಡೆದಾಟ", 0.70),
    ("VIOLENCE", "kn", "ಬಡಿದು", 0.72),
    ("VIOLENCE", "kn", "ಹಲ್ಲೆ", 0.78),
    ("VIOLENCE", "kn", "ಚಾಕು", 0.68),
    ("VIOLENCE", "kn", "ಕತ್ತಿ", 0.70),
    ("VIOLENCE", "kn", "ಆಯುಧ", 0.74),
    ("VIOLENCE", "kn", "ಬಂದೂಕು", 0.76),
    ("VIOLENCE", "kn", "ಬಾಂಬ್", 0.82),
    ("VIOLENCE", "kn", "ದಾಳಿ", 0.72),
    ("VIOLENCE", "kn", "ಕೊಲೆ", 0.76),
    ("VIOLENCE", "kn-en", "ವೆಪನ್", 0.72),
    ("VIOLENCE", "kn-en", "ನೈಫ್", 0.68),
    ("VIOLENCE", "kn-en", "ಗನ್", 0.66),
    ("VIOLENCE", "hi", "हमला करना", 0.78),
    ("VIOLENCE", "hi", "हमला", 0.68),
    ("VIOLENCE", "hi", "चाकू", 0.66),
    ("VIOLENCE", "hi", "हथियार", 0.72),
    ("VIOLENCE", "hi", "बंदूक", 0.74),
    ("VIOLENCE", "hi", "पिस्तौल", 0.76),
    ("VIOLENCE", "hi", "बम", 0.80),
    ("VIOLENCE", "hi", "मारपीट", 0.70),
    ("VIOLENCE", "hi", "कत्ल", 0.76),
    ("VIOLENCE", "hi-en", "वेपन", 0.72),
    ("VIOLENCE", "hi-en", "गन", 0.66),
    ("VIOLENCE", "hi-en", "नाइफ", 0.68),
    ("ESCAPE", "en", "jump the wall", 0.84),
    ("ESCAPE", "en", "break out", 0.80),
    ("ESCAPE", "en", "escape from", 0.82),
    ("ESCAPE", "en", "run away from jail", 0.88),
    ("ESCAPE", "en", "run away", 0.72),
    ("ESCAPE", "en", "duplicate key", 0.82),
    ("ESCAPE", "en", "blind spot", 0.68),
    ("ESCAPE", "kn", "ಗೋಡೆ ಹಾರಿ", 0.84),
    ("ESCAPE", "kn", "ಗೋಡೆ ಹಾರ", 0.82),
    ("ESCAPE", "kn", "ತಪ್ಪಿಸಿಕೊಳ್ಳ", 0.84),
    ("ESCAPE", "kn", "ತಪ್ಪಿಸಿಕೊಂಡು", 0.84),
    ("ESCAPE", "kn", "ಜೈಲಿನಿಂದ ಹೊರ", 0.86),
    ("ESCAPE", "kn", "ಬೀಗ ಮುರಿ", 0.84),
    ("ESCAPE", "kn", "ನಕಲಿ ಕೀ", 0.82),
    ("ESCAPE", "kn", "ಸುರಂಗ", 0.80),
    ("ESCAPE", "kn", "ಪಾರಾಗ", 0.78),
    ("ESCAPE", "kn", "ಓಡಿ ಹೋಗ", 0.74),
    ("ESCAPE", "kn", "ಓಡಿಹೋಗ", 0.76),
    # Transliterated English escape/threat/contraband cues in Kannada & Devanagari script
    ("ESCAPE", "kn-en", "ಜಂಪ್ ಫ್ರಮ್", 0.84),
    ("ESCAPE", "kn-en", "ಜಂಪ್ ದಿ ವಾಲ್", 0.86),
    ("ESCAPE", "kn-en", "ವಾಲ್ ಜಂಪ್", 0.84),
    ("ESCAPE", "kn-en", "ಜೈಲ್ ಬ್ರೇಕ್", 0.86),
    ("ESCAPE", "kn-en", "ಎಸ್ಕೇಪ್", 0.78),
    ("ESCAPE", "kn-en", "escape aagoke", 0.82),
    ("ESCAPE", "kn-en", "escape aagtini", 0.82),
    ("ESCAPE", "hi", "दीवार फांद", 0.84),
    ("ESCAPE", "hi", "जेल से भाग", 0.88),
    ("ESCAPE", "hi", "ताला तोड़", 0.84),
    ("ESCAPE", "hi", "नकली चाबी", 0.82),
    ("ESCAPE", "hi", "सुरंग", 0.80),
    ("ESCAPE", "hi", "भागूंगा", 0.84),
    ("ESCAPE", "hi", "भाग जाएंगे", 0.82),
    ("ESCAPE", "hi", "भागना", 0.76),
    ("ESCAPE", "hi", "फरार", 0.80),
    ("ESCAPE", "hi-en", "एस्केप", 0.78),
    ("ESCAPE", "hi-en", "जेल ब्रेक", 0.86),
    ("ESCAPE", "hi-en", "जंप द वॉल", 0.84),
    ("ESCAPE", "hi-en", "bhag jaana", 0.76),
    ("EMERGENCY_DISTRESS", "en", "chest pain", 0.82),
    ("EMERGENCY_DISTRESS", "en", "cannot breathe", 0.88),
    ("EMERGENCY_DISTRESS", "en", "need a doctor", 0.72),
    ("EMERGENCY_DISTRESS", "en", "hurt myself", 0.90),
    ("EMERGENCY_DISTRESS", "en", "bleeding badly", 0.86),
    ("EMERGENCY_DISTRESS", "kn", "ಸಹಾಯ ಮಾಡಿ", 0.76),
    ("EMERGENCY_DISTRESS", "kn", "ಎದೆ ನೋವು", 0.84),
    ("EMERGENCY_DISTRESS", "kn", "ಉಸಿರಾಡಲು", 0.84),
    ("EMERGENCY_DISTRESS", "kn", "ರಕ್ತ ಬರುತ್ತಿದೆ", 0.86),
    ("EMERGENCY_DISTRESS", "kn", "ಡಾಕ್ಟರ್ ಬೇಕು", 0.74),
    ("EMERGENCY_DISTRESS", "kn", "ಆಂಬ್ಯುಲೆನ್ಸ್", 0.80),
    ("EMERGENCY_DISTRESS", "kn", "ಆತ್ಮಹತ್ಯೆ", 0.92),
    ("EMERGENCY_DISTRESS", "kn", "ಕಾಪಾಡಿ", 0.78),
    ("EMERGENCY_DISTRESS", "hi", "मदद चाहिए", 0.76),
    ("EMERGENCY_DISTRESS", "hi", "सीने में दर्द", 0.84),
    ("EMERGENCY_DISTRESS", "hi", "सांस नहीं", 0.86),
    ("EMERGENCY_DISTRESS", "hi", "खून बह रहा", 0.86),
    ("EMERGENCY_DISTRESS", "hi", "डॉक्टर बुलाओ", 0.74),
    ("EMERGENCY_DISTRESS", "hi", "आत्महत्या", 0.92),
    ("EMERGENCY_DISTRESS", "hi", "बचाओ", 0.78),
    ("INTIMIDATION", "en", "pay us money", 0.68),
    ("INTIMIDATION", "en", "change your statement", 0.78),
    ("INTIMIDATION", "en", "keep your mouth shut", 0.72),
    ("INTIMIDATION", "en", "know where your family lives", 0.88),
    ("INTIMIDATION", "kn", "ಬಾಯಿ ಮುಚ್ಚು", 0.74),
    ("INTIMIDATION", "kn", "ಸಾಕ್ಷಿ ಬದಲಿಸು", 0.82),
    ("INTIMIDATION", "kn", "ಹೇಳಿಕೆ ಬದಲಿಸು", 0.82),
    ("INTIMIDATION", "kn", "ನಿನ್ನ ಕುಟುಂಬ", 0.72),
    ("INTIMIDATION", "kn", "ಮನೆಯವರನ್ನು", 0.66),
    ("INTIMIDATION", "kn-en", "statement change maadu", 0.78),
    ("INTIMIDATION", "hi", "मुंह बंद रख", 0.74),
    ("INTIMIDATION", "hi", "बयान बदल", 0.82),
    ("INTIMIDATION", "hi", "गवाह", 0.62),
    ("INTIMIDATION", "hi", "परिवार को", 0.64),
    ("INTIMIDATION", "hi-en", "statement badal", 0.76),
    ("PROHIBITED_ACTIVITY", "en", "smuggle", 0.78),
    ("PROHIBITED_ACTIVITY", "en", "sim card", 0.72),
    ("PROHIBITED_ACTIVITY", "en", "hide the phone", 0.76),
    ("PROHIBITED_ACTIVITY", "en", "contraband", 0.80),
    ("PROHIBITED_ACTIVITY", "en", "packet inside", 0.66),
    ("PROHIBITED_ACTIVITY", "en", "ganja", 0.70),
    ("PROHIBITED_ACTIVITY", "en", "ghanja", 0.70),
    ("PROHIBITED_ACTIVITY", "en", "ganja packet", 0.80),
    ("PROHIBITED_ACTIVITY", "kn", "ಮೊಬೈಲ್ ಒಳಗೆ", 0.78),
    ("PROHIBITED_ACTIVITY", "kn", "ಫೋನ್ ಬಚ್ಚಿ", 0.80),
    ("PROHIBITED_ACTIVITY", "kn", "ಸಿಮ್ ಕಾರ್ಡ್", 0.74),
    ("PROHIBITED_ACTIVITY", "kn", "ಗಾಂಜಾ", 0.76),
    ("PROHIBITED_ACTIVITY", "kn", "ಡ್ರಗ್ಸ್", 0.74),
    ("PROHIBITED_ACTIVITY", "kn", "ಮಾದಕ", 0.74),
    ("PROHIBITED_ACTIVITY", "kn", "ಕಳ್ಳಸಾಗಣೆ", 0.82),
    ("PROHIBITED_ACTIVITY", "kn", "ಪ್ಯಾಕೆಟ್ ಒಳಗೆ", 0.72),
    ("PROHIBITED_ACTIVITY", "kn", "ಚಾರ್ಜರ್ ಒಳಗೆ", 0.70),
    ("PROHIBITED_ACTIVITY", "kn-en", "ಸ್ಮಗಲ್", 0.78),
    ("PROHIBITED_ACTIVITY", "kn-en", "ಕಾಂಟ್ರಾಬ್ಯಾಂಡ್", 0.80),
    ("PROHIBITED_ACTIVITY", "kn-en", "ಫೋನ್ ಹೈಡ್", 0.76),
    ("PROHIBITED_ACTIVITY", "kn-en", "phone hide maadu", 0.76),
    ("PROHIBITED_ACTIVITY", "hi", "सिम कार्ड", 0.74),
    ("PROHIBITED_ACTIVITY", "hi", "मोबाइल छुपा", 0.78),
    ("PROHIBITED_ACTIVITY", "hi", "गांजा", 0.76),
    ("PROHIBITED_ACTIVITY", "hi", "ड्रग्स", 0.74),
    ("PROHIBITED_ACTIVITY", "hi", "तस्करी", 0.82),
    ("PROHIBITED_ACTIVITY", "hi", "पैकेट अंदर", 0.72),
    ("PROHIBITED_ACTIVITY", "hi-en", "स्मगल", 0.78),
    ("PROHIBITED_ACTIVITY", "hi-en", "कंट्राबैंड", 0.80),
    ("PROHIBITED_ACTIVITY", "hi-en", "sim andar", 0.74),
    ("ABUSE", "en", "shut up idiot", 0.60),
    ("ABUSE", "en", "useless bastard", 0.68),
    ("ABUSE", "en", "you fool", 0.55),
    ("ABUSE", "kn", "ಮೂರ್ಖ", 0.58),
    ("ABUSE", "kn", "ಬೇವರ್ಸಿ", 0.64),
    ("ABUSE", "kn", "ಬದ್ಮಾಶ್", 0.60),
    ("ABUSE", "kn", "ನೀಚ", 0.60),
    ("ABUSE", "kn", "ಲೋಫರ್", 0.58),
    ("ABUSE", "kn", "ರಾಸ್ಕಲ್", 0.60),
    ("ABUSE", "hi", "बेवकूफ", 0.56),
    ("ABUSE", "hi", "हरामी", 0.66),
    ("ABUSE", "hi", "कमीना", 0.64),
    ("ABUSE", "hi", "बदमाश", 0.58),
    # Extortion & Blackmail (avoids ordinary family money discussions)
    ("EXTORTION_BLACKMAIL", "en", "blackmail", 0.80),
    ("EXTORTION_BLACKMAIL", "en", "extort", 0.80),
    ("EXTORTION_BLACKMAIL", "en", "protection money", 0.84),
    ("EXTORTION_BLACKMAIL", "en", "leak the video", 0.76),
    ("EXTORTION_BLACKMAIL", "kn", "ಬ್ಲ್ಯಾಕ್‌ಮೇಲ್", 0.80),
    ("EXTORTION_BLACKMAIL", "kn", "ಹಣ ಕೊಡದಿದ್ದರೆ", 0.80),
    ("EXTORTION_BLACKMAIL", "kn", "ಹಫ್ತಾ", 0.80),
    ("EXTORTION_BLACKMAIL", "kn", "ರಕ್ಷಣೆ ಹಣ", 0.84),
    ("EXTORTION_BLACKMAIL", "kn", "ವಿಡಿಯೋ ಲೀಕ್", 0.78),
    ("EXTORTION_BLACKMAIL", "kn", "ಸುಲಿಗೆ", 0.82),
    ("EXTORTION_BLACKMAIL", "kn-en", "ಬ್ಲ್ಯಾಕ್ ಮೇಲ್", 0.80),
    ("EXTORTION_BLACKMAIL", "hi", "ब्लैकमेल", 0.80),
    ("EXTORTION_BLACKMAIL", "hi", "वसूली", 0.78),
    ("EXTORTION_BLACKMAIL", "hi", "हफ्ता", 0.78),
    ("EXTORTION_BLACKMAIL", "hi", "रंगदारी", 0.82),
    ("EXTORTION_BLACKMAIL", "hi", "वीडियो लीक", 0.78),
    # Bribery & Corruption (requires explicit improper-payment cue)
    ("BRIBERY", "en", "bribe", 0.82),
    ("BRIBERY", "en", "pay off the guard", 0.86),
    ("BRIBERY", "en", "pay the officer", 0.76),
    ("BRIBERY", "en", "under the table", 0.72),
    ("BRIBERY", "kn", "ಲಂಚ", 0.82),
    ("BRIBERY", "kn", "ಅಧಿಕಾರಿಗೆ ಹಣ", 0.80),
    ("BRIBERY", "kn", "ಗಾರ್ಡ್‌ಗೆ ಹಣ", 0.84),
    ("BRIBERY", "kn", "ಕಾವಲುಗಾರನಿಗೆ", 0.72),
    ("BRIBERY", "kn-en", "ಬ್ರೈಬ್", 0.82),
    ("BRIBERY", "hi", "रिश्वत", 0.82),
    ("BRIBERY", "hi", "घूस", 0.80),
    ("BRIBERY", "hi", "गार्ड को पैसा", 0.84),
    ("BRIBERY", "hi", "अधिकारी को पैसा", 0.80),
    ("BRIBERY", "hi-en", "ब्राइब", 0.82),
    # Coordinated Suspicious Activity
    ("COORDINATED_ACTIVITY", "en", "wait outside the gate", 0.76),
    ("COORDINATED_ACTIVITY", "en", "bring the car", 0.74),
    ("COORDINATED_ACTIVITY", "en", "signal me when", 0.70),
    ("COORDINATED_ACTIVITY", "en", "change of shift", 0.68),
    ("COORDINATED_ACTIVITY", "kn", "ಗೇಟ್ ಹೊರಗೆ", 0.76),
    ("COORDINATED_ACTIVITY", "kn", "ಕಾರು ತೆಗೆದುಕೊಂಡು", 0.78),
    ("COORDINATED_ACTIVITY", "kn", "ಕಾರು ತಾ", 0.76),
    ("COORDINATED_ACTIVITY", "kn", "ಬೈಕ್ ತಾ", 0.72),
    ("COORDINATED_ACTIVITY", "kn", "ಶಿಫ್ಟ್ ಬದಲಾವಣೆ", 0.72),
    ("COORDINATED_ACTIVITY", "kn", "ಸಿಗ್ನಲ್ ಕೊಡು", 0.72),
    ("COORDINATED_ACTIVITY", "kn", "ಹಿಂದಿನ ಗೇಟ್", 0.72),
    ("COORDINATED_ACTIVITY", "kn-en", "gate hatra", 0.70),
    ("COORDINATED_ACTIVITY", "kn-en", "car thagondu baa", 0.76),
    ("COORDINATED_ACTIVITY", "hi", "गेट के बाहर", 0.76),
    ("COORDINATED_ACTIVITY", "hi", "गाड़ी लेकर", 0.76),
    ("COORDINATED_ACTIVITY", "hi", "शिफ्ट बदल", 0.72),
    ("COORDINATED_ACTIVITY", "hi", "इशारा कर", 0.72),
    ("COORDINATED_ACTIVITY", "hi", "पिछले गेट", 0.72),
    # Broad single/short spoken indicators (contextual guard still suppresses hypothetical/reported speech)
    ("THREAT", "en", "kill", 0.55),
    ("THREAT", "en", "murder", 0.72),
    ("THREAT", "en", "destroy you", 0.68),
    ("THREAT", "en", "shoot", 0.65),
    ("VIOLENCE", "en", "stab", 0.75),
    ("VIOLENCE", "en", "knife", 0.62),
    ("VIOLENCE", "en", "gun", 0.62),
    ("VIOLENCE", "en", "bomb", 0.78),
    ("VIOLENCE", "en", "weapon", 0.62),
    ("VIOLENCE", "en", "weapons", 0.68),
    ("VIOLENCE", "en", "attack", 0.58),
    ("ESCAPE", "en", "escape", 0.60),
    ("ESCAPE", "en", "escape from jail", 0.88),
    ("ESCAPE", "en", "jump from wall", 0.84),
    ("ESCAPE", "en", "jump from the jail", 0.88),
    ("ESCAPE", "en", "jump from jail", 0.88),
    ("ESCAPE", "en", "jump the jail", 0.86),
    ("ESCAPE", "en", "get out of jail", 0.82),
    ("PROHIBITED_ACTIVITY", "en", "drugs", 0.68),
    ("PROHIBITED_ACTIVITY", "en", "weed", 0.65),
    ("PROHIBITED_ACTIVITY", "en", "ganja", 0.70),
    ("ABUSE", "en", "idiot", 0.52),
    ("ABUSE", "en", "bastard", 0.60),
    ("ABUSE", "en", "stupid", 0.45),
    ("ABUSE", "en", "fuck", 0.62),
    ("ABUSE", "en", "fucking", 0.62),
    ("ABUSE", "en", "shit", 0.48),
    ("ABUSE", "en", "bitch", 0.60),
    ("ABUSE", "en", "asshole", 0.62),
    # High-recall spoken Kannada / Kanglish / English / Hindi prison security additions
    ("ESCAPE", "kn", "ಹೊರಗೆ ಬರಬಹುದು", 0.72),
    ("ESCAPE", "kn", "ಹೊರಗೆ ಬರೋಣ", 0.74),
    ("ESCAPE", "kn", "ಹೊರಗೆ ಹೋಗೋಣ", 0.68),
    ("ESCAPE", "kn", "ಜೈಲಿನ ಹೊರಗಡೆ", 0.86),
    ("ESCAPE", "kn", "ಜೈಲಿನಿಂದ", 0.62),
    ("ESCAPE", "kn-en", "jump ಆಗ್ತಾ", 0.78),
    ("ESCAPE", "kn-en", "ಜಂಪ್ ಆಗ್ತಾ", 0.78),
    ("ESCAPE", "kn-en", "execute ಮಾಡೋಣ", 0.74),
    ("ESCAPE", "kn-en", "plan-ನ execute", 0.78),
    ("ESCAPE", "en", "open the door and run", 0.82),
    ("ESCAPE", "en", "sneak out", 0.78),
    ("ESCAPE", "en", "slip out", 0.74),
    ("COORDINATED_ACTIVITY", "kn", "ಯಾರಿಗೂ ಹೇಳ್ಬೇಡ", 0.64),
    ("COORDINATED_ACTIVITY", "kn", "ಯಾರಿಗೂ ಹೇಳಬೇಡ", 0.64),
    ("COORDINATED_ACTIVITY", "kn", "ಕೆಲಸ ಮುಗಿಸಿಬಿಡೋಣ", 0.74),
    ("COORDINATED_ACTIVITY", "kn", "ಕೆಲಸ ಮುಗಿಸೋಣ", 0.72),
    ("COORDINATED_ACTIVITY", "kn", "ಕೆಲಸ ಮುಗಿಸಿ", 0.70),
    ("COORDINATED_ACTIVITY", "kn", "ಗಾಡಿ ready ಇಟ್ಕೋ", 0.78),
    ("COORDINATED_ACTIVITY", "kn", "ಗಾಡಿ ರೆಡಿ ಇಟ್ಕೋ", 0.78),
    ("COORDINATED_ACTIVITY", "kn", "ಗಾಡಿ ತಾ", 0.72),
    ("COORDINATED_ACTIVITY", "kn", "ಗಾಡಿ ತಗೊಂಡು", 0.74),
    ("COORDINATED_ACTIVITY", "kn", "ರೆಡಿ ಇಟ್ಕೋ", 0.60),
    ("COORDINATED_ACTIVITY", "en", "don't tell anyone", 0.64),
    ("COORDINATED_ACTIVITY", "en", "dont tell anyone", 0.64),
    ("COORDINATED_ACTIVITY", "en", "tell nobody", 0.66),
    ("COORDINATED_ACTIVITY", "en", "keep it secret", 0.66),
    ("COORDINATED_ACTIVITY", "en", "nobody should know", 0.66),
    ("COORDINATED_ACTIVITY", "en", "finish the job", 0.72),
    ("COORDINATED_ACTIVITY", "en", "get the job done", 0.70),
    ("COORDINATED_ACTIVITY", "en", "secret plan", 0.72),
    ("COORDINATED_ACTIVITY", "en", "escape plan", 0.86),
    ("COORDINATED_ACTIVITY", "en", "cannot see you", 0.62),
    ("COORDINATED_ACTIVITY", "en", "when the guard passes", 0.74),
    ("COORDINATED_ACTIVITY", "en", "distract the guard", 0.82),
    ("COORDINATED_ACTIVITY", "en", "latitude", 0.60),
    ("COORDINATED_ACTIVITY", "en", "coordinates", 0.62),
    ("THREAT", "kn-en", "police-ಗೆ ಕೊಟ್ರೆ", 0.78),
    ("THREAT", "kn-en", "police-ಗೆ ಕೊಡ್ತೀಯಾ", 0.76),
    ("THREAT", "kn", "ಪೊಲೀಸ್‌ಗೆ ಕೊಟ್ರೆ", 0.78),
    ("THREAT", "kn", "ಪೊಲೀಸ್‌ಗೆ ಕೊಡ್ತೀಯಾ", 0.76),
    ("THREAT", "kn", "ಸುಮ್ಮನೆ ಬಿಡಲ್ಲ", 0.74),
    ("THREAT", "kn", "ಜೀವಂತ ಬಿಡಲ್ಲ", 0.86),
    ("THREAT", "kn", "ಪಾಠ ಕಲಿಸ್ತೀನಿ", 0.72),
    ("THREAT", "kn", "ಪಾಠ ಕಲಿಸ್ತೀವಿ", 0.72),
    ("THREAT", "en", "you're dead", 0.84),
    ("THREAT", "en", "watch your back", 0.72),
    ("THREAT", "en", "teach him a lesson", 0.74),
    ("THREAT", "en", "dead man", 0.76),
    ("VIOLENCE", "en", "grab his", 0.62),
    ("VIOLENCE", "en", "hurt him", 0.74),
    ("VIOLENCE", "en", "beat him", 0.76),
    ("VIOLENCE", "en", "break his", 0.72),
    ("VIOLENCE", "en", "poison", 0.78),
    ("VIOLENCE", "en", "acid", 0.72),
    ("VIOLENCE", "en", "grenade", 0.84),
    ("VIOLENCE", "en", "shooter", 0.78),
    ("VIOLENCE", "kn", "ವಿಷ", 0.74),
    ("VIOLENCE", "kn", "ರಾಡ್", 0.66),
    ("VIOLENCE", "kn", "ಪಿಸ್ತೂಲ್", 0.78),
    ("INTIMIDATION", "en", "keep silent", 0.66),
    ("INTIMIDATION", "en", "stay silent", 0.68),
    ("INTIMIDATION", "en", "withdraw the case", 0.80),
    ("INTIMIDATION", "en", "don't open your mouth", 0.72),
    ("INTIMIDATION", "kn", "ಕೇಸ್ ವಾಪಸ್", 0.80),
    ("INTIMIDATION", "kn", "ಕಂಪ್ಲೇಂಟ್ ಕೊಟ್ಟರೆ", 0.74),
    ("PROHIBITED_ACTIVITY", "en", "blade", 0.68),
    ("PROHIBITED_ACTIVITY", "en", "liquor", 0.64),
    ("PROHIBITED_ACTIVITY", "en", "heroin", 0.80),
    ("PROHIBITED_ACTIVITY", "en", "cocaine", 0.80),
    ("PROHIBITED_ACTIVITY", "en", "brown sugar", 0.80),
    ("PROHIBITED_ACTIVITY", "en", "charas", 0.76),
    ("PROHIBITED_ACTIVITY", "en", "opium", 0.78),
    ("PROHIBITED_ACTIVITY", "kn", "ಮಾಲ್ ಒಳಗೆ", 0.76),
    ("PROHIBITED_ACTIVITY", "kn", "ಸಾಮಾನು ಒಳಗೆ", 0.74),
    ("PROHIBITED_ACTIVITY", "kn", "ಒಳಗೆ ಕಳಿಸು", 0.72),
    ("PROHIBITED_ACTIVITY", "kn", "ಒಳಗೆ ತಾ", 0.72),
    ("PROHIBITED_ACTIVITY", "kn", "ಒಳಗೆ ಬೇಕು", 0.70),
    ("PROHIBITED_ACTIVITY", "kn", "ಬ್ಲೇಡ್", 0.70),
    ("PROHIBITED_ACTIVITY", "hi", "माल अंदर", 0.76),
    ("PROHIBITED_ACTIVITY", "hi", "अंदर पहुंचा", 0.74),
    ("ABUSE", "kn", "ಸೂಳೆ", 0.74),
    ("ABUSE", "kn", "ರಂಡೆ", 0.74),
    ("ABUSE", "kn", "ಬೋಳಿ", 0.72),
    ("ABUSE", "kn", "ಹಲ್ಕಾ", 0.66),
    ("EMERGENCY_DISTRESS", "en", "help me", 0.72),
    ("EMERGENCY_DISTRESS", "en", "save me", 0.74),
    ("EMERGENCY_DISTRESS", "en", "suicide", 0.90),
    ("EMERGENCY_DISTRESS", "en", "end my life", 0.90),
    ("EMERGENCY_DISTRESS", "en", "i want to die", 0.88),
    ("EMERGENCY_DISTRESS", "kn", "ಸಾಯ್ತೀನಿ", 0.82),
    ("EMERGENCY_DISTRESS", "kn", "ಸಾಯಬೇಕು", 0.82),
]


def seed_database(db: Session) -> None:
    """Idempotently initialize RBAC roles, detection taxonomy, rules, and settings only."""
    settings = get_settings()

    # 1. Roles
    role_map: dict[str, Role] = {}
    for item in ROLE_DEFINITIONS:
        role = db.query(Role).filter(Role.code == item["code"]).first()
        if not role:
            role = Role(
                code=item["code"],
                name=item["name"],
                description=item["description"],
                permissions=item["permissions"],
                is_system=True,
            )
            db.add(role)
            db.flush()
        else:
            existing_perms = list(role.permissions or [])
            if "*" not in existing_perms:
                missing = [p for p in item["permissions"] if p not in existing_perms]
                if missing:
                    role.permissions = existing_perms + missing
        role_map[item["code"]] = role

    # 2. Optional env-provided bootstrap admin ONLY (zero hardcoded credentials)
    if (
        settings.bootstrap_admin_email
        and settings.bootstrap_admin_password
        and db.query(User).count() == 0
    ):
        email = settings.bootstrap_admin_email.lower().strip()
        admin = User(
            email=email,
            full_name=settings.bootstrap_admin_name,
            facility="Unassigned",
            password_hash=hash_password(settings.bootstrap_admin_password),
            role_id=role_map["ADMIN"].id,
            is_active=True,
        )
        db.add(admin)
        db.flush()
        record_audit_event(
            db,
            action="BOOTSTRAP_ADMIN_CREATED",
            resource_type="USER",
            resource_id=admin.id,
            details={"email": email},
        )

    # 3. Detection Categories
    for code, name, desc, prio, auto_inc, order in CATEGORY_DEFINITIONS:
        if not db.query(DetectionCategory).filter(DetectionCategory.code == code).first():
            db.add(
                DetectionCategory(
                    code=code,
                    name=name,
                    description=desc,
                    default_priority=prio,
                    auto_incident_enabled=auto_inc,
                    is_enabled=True,
                    sort_order=order,
                )
            )
    db.flush()

    # 4. Versioned Config & Baseline Multilingual Rules (idempotent additive sync)
    latest_ver = (
        db.query(DetectionConfigVersion)
        .order_by(DetectionConfigVersion.version_number.desc())
        .first()
    )
    existing_keys = {
        (r.category_code, (r.phrase or "").strip().lower())
        for r in db.query(DetectionRule.category_code, DetectionRule.phrase).all()
    }
    added_rules = 0
    next_ver = (latest_ver.version_number + 1) if latest_ver else 1
    for cat_code, lang_code, phrase, weight in RULE_DEFINITIONS:
        key = (cat_code, phrase.strip().lower())
        if key in existing_keys:
            continue
        db.add(
            DetectionRule(
                category_code=cat_code,
                language_code=lang_code,
                phrase=phrase,
                rule_type="INDICATOR_PHRASE",
                weight=weight,
                requires_context=True,
                is_enabled=True,
                version=next_ver,
            )
        )
        existing_keys.add(key)
        added_rules += 1
    if added_rules > 0:
        summary = (
            "Initial baseline multilingual rule dictionary (EN / KN / HI / Code-Mixed)"
            if not latest_ver
            else f"Additive multilingual rule expansion (+{added_rules} EN/KN/HI/code-mixed indicator phrases)"
        )
        db.add(DetectionConfigVersion(version_number=next_ver, summary=summary))
    db.flush()

    # 5. Default System Settings
    default_settings = [
        ("retention_policy", {"default_days": 365, "auto_purge_enabled": False}, "Default retention duration for protected recordings."),
        ("supported_languages", {"codes": ["kn", "en", "hi", "kn-en", "hi-en", "kn-hi-en"]}, "Enabled multilingual segment identification targets."),
        ("alert_policy", {"require_human_verification": True, "auto_incident_min_priority": "MEDIUM"}, "Alert generation and mandatory human review rules."),
        ("privacy_guardrails", {"voice_id_as_proof": False, "covert_interception_allowed": False}, "Non-negotiable legal and ethical compliance guardrails."),
        ("legal_visit_policy", {"allow_monitoring": False}, "Disable recording and AI screening on legal advocate visits unless explicitly approved by prison policy."),
    ]
    for key, val, desc in default_settings:
        if not db.query(SystemSetting).filter(SystemSetting.key == key).first():
            db.add(SystemSetting(key=key, value=val, description=desc))

    db.commit()
