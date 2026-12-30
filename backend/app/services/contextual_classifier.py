"""Contextual conversation intelligence engine.

Design principles:
- Analyzes conversational context, NOT isolated negative keywords.
- Explicitly distinguishes:
  1. DIRECT_INDICATOR — direct threat, coercion, planning, or distress cues.
  2. REPORTED_SPEECH — speaker quoting/reporting what someone else said.
  3. HYPOTHETICAL — fictional, movie, joking, or negated discussion.
  4. ROUTINE_CONTEXT — ordinary communication.
- Reads versioned detection rules from the database so administrators can
  tune rules without modifying application code.
- Never determines guilt, identity, or criminal intent; outputs are preliminary
  decision-support indicators requiring human officer verification.
"""

from __future__ import annotations

import re
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import List, Optional

from sqlalchemy.orm import Session

from app.models.entities import DetectionCategory, DetectionConfigVersion, DetectionRule

# Context markers indicating reported speech (someone reporting a threat)
REPORTED_SPEECH_MARKERS = [
    "he told me", "she told me", "they told me", "he said", "she said", "they said",
    "someone threatened", "heard him say", "heard them say", "lawyer said", "police said",
    "told the officer", "in my statement", "complaint that", "reported that",
    "quoted", "quoting", "read out", "reading aloud",
    "news report", "in the news", "newspaper", "article said", "on tv", "headline",
    "according to police", "court hearing", "read in the paper",
    "ಅವರು ಹೇಳಿದರು", "ಅವನು ಹೇಳಿದ", "ಅವಳು ಹೇಳಿದಳು", "ಹೇಳಿದ್ದಾನೆ", "ಸುದ್ದಿಯಲ್ಲಿ", "ಪೇಪರ್‌ನಲ್ಲಿ", "ಟಿವಿಯಲ್ಲಿ",
    "అతను చెప్పాడు", "ఆమె చెప్పింది", "వాళ్ళు చెప్పారు", "వార్తల్లో", "పేపర్లో", "టీవీలో",
    "അവൻ പറഞ്ഞു", "അവൾ പറഞ്ഞു", "അവർ പറഞ്ഞു", "വാർത്തയിൽ", "പത്രത്തിൽ", "ടിവിയിൽ",
    "அவன் சொன்னான்", "அவர்கள் சொன்னார்கள்", "செய்தியில்",
    "उसने कहा", "उन्होंने बताया", "किसी ने कहा", "बोल रहा था", "समाचार में", "खबर में", "अखबार में",
    "avanu helida", "avaru helidru", "avanu heliddu", "avalu helidlu", "kelidde",
    "atanu cheppadu", "avan paranju",
    "news nalli", "paper nalli", "suddhiyalli", "usne kaha", "unhone bataya",
]

# Context markers indicating hypothetical, fictional, or negated/denied statements
HYPOTHETICAL_MARKERS = [
    "in the movie", "in that film", "tv serial", "like a joke", "just joking",
    "if someone", "hypothetical", "never would", "would never", "i don't want to hurt",
    "not threatening", "don't hurt", "no violence", "stop fighting", "avoid trouble",
    "did not threaten", "didn't threaten", "never threatened", "not going to kill",
    "not going to hurt", "won't hurt", "would not hurt", "did not say", "didn't say",
    "never said", "i am not threatening", "i never threatened", "never hit", "did not hit",
    "ಸಿನಿಮಾದಲ್ಲಿ", "ಚಿತ್ರದಲ್ಲಿ", "ತಮಾಷೆ", "ಜೋಕ್", "ಸುಮ್ಮನೆ ಹೇಳಿದೆ",
    "ಬೆದರಿಕೆ ಹಾಕಿಲ್ಲ", "ಹಾಕಿಲ್ಲ", "ಹೇಳಿಲ್ಲ", "ಕೊಲ್ಲುವುದಿಲ್ಲ", "ಮಾಡುವುದಿಲ್ಲ",
    "సినిమాలో", "తమాషా", "జోక్", "ఊరికే అన్నాను", "బెదిరించలేదు", "చంపను", "చెయ్యను",
    "സിനിമയിൽ", "തമാശ", "ജോക്ക്", "വെറുതെ പറഞ്ഞു", "ഭീഷണിപ്പെടുത്തിയില്ല", "കൊല്ലില്ല",
    "படத்தில்", "சினிமாவில்", "தமாஷ்", "ஜோக்",
    "फिल्म में", "मज़ाक", "मजाक", "अगर कोई", "कहानी में",
    "movie nalli", "film nalli", "cinemadalli", "cinemalo", "joke maadte", "joke madte",
    "thamashe", "tamase", "sumne helide", "summane helide",
    "bedarike hakilla", "bedrike hakilla", "helilla", "maadilla", "madilla",
    "maadalla", "madalla", "kollalla", "hodedilla", "sullu", "nija alla",
    "mazak tha", "film mein", "nahi dhamkaya", "maine nahi kaha",
]

# Directness/actionability amplifiers
DIRECT_ACTION_MARKERS = [
    "tonight", "tomorrow", "right now", "midnight", "when i get out", "when he comes",
    "i will", "we will", "we are going to", "you better", "make sure", "don't tell anyone",
    "dont tell anyone", "tell nobody", "keep quiet", "keep it secret", "arrange", "deliver",
    "behind the", "at the gate", "ready", "execute",
    "ಇಂದು ರಾತ್ರಿ", "ಇವತ್ತು ರಾತ್ರಿ", "ನಾಳೆ", "ನಾನು ಮಾಡುತ್ತೇನೆ", "ಯಾರಿಗೂ ಹೇಳಬೇಡ", "ಯಾರಿಗೂ ಹೇಳ್ಬೇಡ",
    "ಈಗಲೇ", "ರೆಡಿ ಇರು", "ರೆಡಿ ಇಟ್ಕೋ", "ಸಿದ್ಧ ಇರು", "ಪಕ್ಕಾ", "ಆಮೇಲೆ",
    "ఈ రాత్రి", "రేపు", "ఇప్పుడే", "రెడీగా ఉండు", "సిద్ధంగా ఉండు", "ఎవరికీ చెప్పకు", "తర్వాత",
    "ഇന്ന് രാത്രി", "നാളെ", "ഇപ്പോൾ", "റെഡിയായിരിക്കൂ", "ആരോടും പറയരുത്", "തയ്യാറായിരിക്ക്",
    "நாளைக்கு", "நாளை", "இப்பவே", "ரெடியா இரு", "ready-ஆ", "யாரிடமும் சொல்லாதே",
    "आज रात", "कल", "मैं करूँगा", "किसी को मत बताना", "अभी", "तैयार रहो",
    "naale", "indu ratri", "igale", "yaarigu helbeda", "yarigu helbeda",
    "evariki cheppaku", "aarodum parayaruthu",
    "ready iru", "kalsu", "kalisu", "aaj raat", "kisi ko mat batana",
]

PRIORITY_RANK = {"CRITICAL": 4, "HIGH": 3, "MEDIUM": 2, "LOW": 1, "INFO": 0}


@dataclass
class ClassificationOutput:
    category_code: str
    category_name: str
    priority: str
    context_classification: str  # DIRECT_INDICATOR | REPORTED_SPEECH | HYPOTHETICAL | ROUTINE_CONTEXT
    confidence: Optional[float]
    explanation: str
    matched_signals: List[str] = field(default_factory=list)
    should_alert: bool = False
    should_create_incident: bool = False
    model_name: str = "contextual-rules-v1"
    config_version: int = 1
    evidence_strength: str = "RULE_BASED_SCORE"  # RULE_BASED_SCORE | AUXILIARY_ML_SCORE | SUPPRESSED_BY_CONTEXT | NO_INDICATOR


class BaseContextualClassifier(ABC):
    """Abstract interface so local transformer/LLM classifiers can plug in cleanly."""

    @abstractmethod
    def classify_segment(
        self,
        text: str,
        language_code: str,
        db: Session,
        neighbor_context: str = "",
    ) -> ClassificationOutput:
        raise NotImplementedError


def _normalize_kanglish(text: str) -> str:
    """Fold common Romanized Kannada/Hindi spelling & aspiration variants."""
    s = (text or "").lower()
    for src, dst in (
        ("th", "t"),
        ("dh", "d"),
        ("kh", "k"),
        ("bh", "b"),
        ("ph", "p"),
        ("gh", "g"),
        ("aa", "a"),
        ("ee", "i"),
        ("oo", "u"),
        ("uu", "u"),
        ("ii", "i"),
        ("ll", "l"),
        ("tt", "t"),
        ("dd", "d"),
        ("kk", "k"),
        ("pp", "p"),
    ):
        s = s.replace(src, dst)
    return s


# Romanized Kannada / Kanglish phrases grouped by category (handles spelling/pronunciation variants)
KANGLISH_PHRASE_RULES: List[tuple[str, float, List[str]]] = [
    (
        "THREAT",
        0.78,
        [
            "kolluthene", "koltini", "kollthini", "kollutini", "mugistini", "mugisthini",
            "nodkotini", "nodkothini", "ninnanna bidalla", "bedarike", "bedrike",
            "hudukikondu", "horage bandre", "life mugisu",
        ],
    ),
    (
        "VIOLENCE",
        0.78,
        [
            "hoditini", "hodedu haaku", "hodedu haku", "kaththi", "chaaku", "chaku",
            "blood barbeku", "kai kaalu muri", "kai kalu muri",
        ],
    ),
    (
        "ESCAPE",
        0.80,
        [
            "tappisiko", "tappiskoloke", "paraagu", "paragu", "jail inda hogu",
            "gode haari", "gode hari", "gate hatra ready",
        ],
    ),
    (
        "PROHIBITED_ACTIVITY",
        0.76,
        [
            "olage kalsu", "olage kalisu", "samaana", "bachidu", "phone kalsu",
            "sim kalsu", "ganja packet", "blade kalsu",
        ],
    ),
    (
        "BRIBERY",
        0.76,
        [
            "lancha", "lancca", "guard ge duddu", "officer ge duddu", "setting madu",
            "setting maadu", "rate fix madu",
        ],
    ),
    (
        "EXTORTION",
        0.76,
        [
            "duddu kodilla andre", "hana kodilla andre", "family ge tondare",
        ],
    ),
]


def _has_marker(haystack: str, markers: List[str]) -> Optional[str]:
    lowered = haystack.lower()
    norm_haystack = _normalize_kanglish(lowered)
    for m in markers:
        ml = m.lower()
        if ml in lowered:
            return m
        # Normalize matching for multi-char Romanized phrases to catch spelling variations
        if ml.isascii() and len(ml) >= 6:
            mn = _normalize_kanglish(ml)
            if len(mn) >= 5 and re.search(rf"\b{re.escape(mn)}\b", norm_haystack):
                return m
    return None


# Word-order-independent multilingual concept pairs for code-mixed speech
# (e.g., "jail-ಇಂದ jump", "car-ಇಂದ horn", "நான் horn அடிச்சிட்ட அப்புறமா நீ jump அடி").
# Each tuple: (category_code, weight, group_a_terms, group_b_terms)
# Both a term from group_a AND a term from group_b must match (order-independent).
# Still gated by HYPOTHETICAL / REPORTED_SPEECH suppression!
CODE_MIX_COOCCURRENCE_RULES: List[tuple[str, float, List[str], List[str]]] = [
    (
        "ESCAPE",
        0.84,
        [
            "jail", "prison", "wall", "fence", "lock", "bar", "bars", "cell", "door", "gate",
            "ಜೈಲ್", "ಜೈಲು", "ಜೈಲಿನ", "ಗೋಡೆ", "ಬೀಗ", "ಸರಳು", "ಹೊರಗಡೆ", "ಬಾಗಿಲು",
            "జైలు", "జైల్", "గోడ", "తాళం", "బయట", "తలుపు",
            "ജയിൽ", "ജയിലിൽ", "മതിൽ", "പൂട്ട്", "പുറത്ത്", "വാതിൽ",
            "ஜெயில்", "சுவர்", "பூட்டு", "வெளியே",
            "जेल", "दीवार", "ताला", "बाहर",
        ],
        [
            "jump", "climb", "escape", "break", "slip", "sneak", "cut", "flee", "run", "execute",
            "ಜಂಪ್", "ಹಾರ", "ಹಾರಿ", "ತಪ್ಪಿಸ", "ಪಾರಾಗ", "ಓಡಿ", "ಮುರಿ", "ಹೊರಗೆ ಬರ", "ಹೊರಗಡೆ",
            "జంప్", "దూకు", "తప్పించు", "పారిపో", "పగుల", "బయటకు",
            "ചാട", "ചാടി", "രക്ഷപ്പെട", "ഓടി", "പൊട്ടി", "പുറത്തു",
            "குதி", "தப்பி", "பாய்", "உடை", "ஓடி",
            "जंप", "फांद", "भाग", "फरार", "एस्केप", "तोड़",
        ],
    ),
    (
        "COORDINATED_ACTIVITY",
        0.78,
        [
            "jump", "escape", "run", "flee", "slip", "sneak",
            "ಜಂಪ್", "ಹೊರಗೆ ಬರ", "ತಪ್ಪಿಸ", "ಪಾರಾಗ",
            "జంప్", "తప్పించు", "పారిపో", "దూకు",
            "ചാട", "രക്ഷപ്പെട", "ഓടി",
            "குதி", "தப்பி", "भाग", "फरार",
        ],
        [
            "gaadi", "car", "bike", "van", "auto", "vehicle", "cab", "taxi", "ready", "wait", "outside", "gate", "tools",
            "ಗಾಡಿ", "ಕಾರು", "ಬೈಕ್", "ವಾಹನ", "ರೆಡಿ", "ಇಟ್ಕೋ", "ಹೊರಗೆ", "ಹೊರಗಡೆ", "ಗೇಟ್", "ಕಾಯ",
            "కారు", "బండి", "బైక్", "రెడీ", "బయట", "గేట్", "ఆగు",
            "കാർ", "വണ്ടി", "ബൈക്ക്", "റെഡി", "പുറത്ത്", "ഗേറ്റ്", "കാത്തിരി",
            "கார்", "பைக்", "ரெடி", "வெளியே", "காத்திரு",
            "गाड़ी", "बाइक", "तैयार", "बाहर", "गेट",
        ],
    ),
    (
        "COORDINATED_ACTIVITY",
        0.74,
        [
            "horn", "signal", "flash", "whistle",
            "ಹಾರ್ನ್", "ಸಿಗ್ನಲ್", "ಸನ್ನೆ",
            "ஹார்ன்", "சிக்னல்",
            "हॉर्न", "इशारा", "सिग्नल",
        ],
        [
            "car", "bike", "van", "gaadi", "gate", "jump", "wall", "jail", "outside", "ready", "escape", "leave", "run",
            "ಕಾರು", "ಬೈಕ್", "ಗಾಡಿ", "ಗೇಟ್", "ಜಂಪ್", "ಜೈಲ್", "ಹೊರಗೆ", "ಹೊರಗಡೆ", "ರೆಡಿ", "ಹೋಗ್ಬಿಡೋಣ", "ಬಂದುಬಿಡು",
            "கார்", "பைக்", "கேட்", "வெளியே", "போயிடலாம்",
            "गाड़ी", "गेट", "बाहर", "तैयार", "भाग",
        ],
    ),
    (
        "COORDINATED_ACTIVITY",
        0.72,
        [
            "car", "bike", "van", "vehicle", "gaadi", "auto", "cab", "taxi",
            "ಕಾರು", "ಬೈಕ್", "ವಾಹನ", "ಗಾಡಿ",
            "கார்", "பைக்",
            "गाड़ी", "बाइक",
        ],
        [
            "gate", "outside", "wait", "ready", "horn", "tools", "shift", "pick up", "escape", "jail", "jump", "time", "midnight",
            "ಗೇಟ್", "ಹೊರಗೆ", "ಹೊರಗಡೆ", "ಕಾಯ", "ರೆಡಿ", "ಇಟ್ಕೋ", "ಶಿಫ್ಟ್", "ಜೈಲ್", "ಬಂದುಬಿಡು", "ಗಂಟೆಗೆ", "ತಾ", "ತಗೊಂಡು",
            "கேட்", "வெளியே", "ரெடி", "காத்திரு",
            "गेट", "बाहर", "इंतजार", "शिफ्ट", "जेल",
        ],
    ),
    (
        "COORDINATED_ACTIVITY",
        0.72,
        [
            "guard", "guards", "warden", "constable", "sentry",
            "ಗಾರ್ಡ್", "ಕಾವಲುಗಾರ", "ಕಾವಲು",
            "கார்டு", "காவலர்",
            "गार्ड", "सिपाही",
        ],
        [
            "passes", "pass by", "cannot see", "can't see", "not see", "distract", "blind", "sleep", "away", "cry", "grab", "busy", "change", "shift",
            "ಮಲಗ", "ನೋಡಲ್ಲ", "ಶಿಫ್ಟ್", "ಬದಲಾಗ", "ಇರಲ್ಲ", "ಗಮನ",
            "தூங்க", "ஷிப்ட்", "सो", "शिफ्ट",
        ],
    ),
    (
        "COORDINATED_ACTIVITY",
        0.74,
        [
            "plan", "job", "task", "mission", "operation",
            "ಪ್ಲಾನ್", "ಕೆಲಸ", "ಯೋಜನೆ",
            "பிளான்", "வேலை",
            "प्लान", "काम",
        ],
        [
            "execute", "finish", "complete", "tonight", "tomorrow", "midnight", "secret", "ready", "outside", "jail",
            "ಮುಗಿಸ", "ಮುಗಿಸಿ", "ಮಾಡೋಣ", "ಜೈಲಿನ", "ಹೊರಗಡೆ", "ಹೊರಗೆ", "ಹೇಳ್ಬೇಡ", "ಹೇಳಬೇಡ", "ನಾಳೆ", "ರಾತ್ರಿ", "ರೆಡಿ",
            "முடி", "ரெடி", "வெளியே",
            "खत्म", "कल", "रात", "बाहर",
        ],
    ),
    (
        "COORDINATED_ACTIVITY",
        0.70,
        [
            "latitude", "longitude", "coordinates", "location", "drop point", "pickup point",
            "ಲೊಕೇಶನ್", "ಜಾಗ", "ಸ್ಥಳ",
        ],
        [
            "meet", "stay", "wait", "come", "reach", "send", "share", "gate", "car", "bike", "ready", "night", "tomorrow",
            "ಇರೋಣ", "ಬಾ", "ಕಾಯ", "ಕಳಿಸು", "ನಿಲ್ಲಿಸು", "ಗಾಡಿ", "ಕಾರು", "ಗೇಟ್", "ರೆಡಿ", "ನಾಳೆ", "ರಾತ್ರಿ",
        ],
    ),
    (
        "PROHIBITED_ACTIVITY",
        0.76,
        [
            "phone", "mobile", "sim", "charger", "packet", "parcel", "package", "drugs", "ganja", "weed", "contraband", "blade", "tools", "maal", "pills", "powder", "bottle", "liquor",
            "ಫೋನ್", "ಮೊಬೈಲ್", "ಸಿಮ್", "ಪ್ಯಾಕೆಟ್", "ಗಾಂಜಾ", "ಡ್ರಗ್ಸ್", "ಸಾಮಾನು", "ಮಾಲ್", "ಬಾಟಲ್", "ಮಾತ್ರೆ", "ಚಾರ್ಜರ್",
            "ఫోన్", "మొబైల్", "సిమ్", "ప్యాకెట్", "గంజాయి", "డ్రగ్స్", "మాల్", "సరుకు",
            "ഫോൺ", "മൊബൈൽ", "സിം", "പാക്കറ്റ്", "കഞ്ചാവ്", "മയക്കുമരുന്ന്", "സാധനം",
            "போன்", "மொபைல்", "சிம்", "கஞ்சா", "டூல்ஸ்",
            "फोन", "मोबाइल", "सिम", "पैकेट", "गांजा", "ड्रग्स", "माल",
        ],
        [
            "hide", "smuggle", "inside", "sneak", "pass", "throw", "drop", "bring", "keep hidden", "secretly", "conceal", "gate", "wall", "deliver",
            "ಒಳಗೆ", "ಬಚ್ಚಿ", "ಕಳ್ಳಸಾಗಣೆ", "ಹೈಡ್", "ತಗೊಂಡು ಬಂದು", "ತಾ", "ತಂದ್ಬಿಡು", "ಇಟ್ಬಿಡು", "ಎಸೆ", "ಕಳಿಸು", "ಗೇಟ್", "ಗೋಡೆ", "ಯಾರಿಗೂ",
            "లోపల", "దాచు", "దొంగతనంగా", "పంపించు", "తే", "పడేయ్", "గేట్", "గోడ",
            "അകത്ത്", "ഒളിപ്പി", "കടത്തു", "എറിയ", "കൊണ്ടുവാ", "ഗേറ്റ്", "മതിൽ",
            "உள்ளே", "ஒளி", "மறைத்து", "கொண்டு வா",
            "अंदर", "छुपा", "तस्करी", "पहुंचा",
        ],
    ),
    (
        "THREAT",
        0.76,
        [
            "police", "cops", "inform", "informer", "snitch", "complaint", "witness",
            "ಪೊಲೀಸ್", "ಪೋಲೀಸ್", "ಸಾಕ್ಷಿ", "ಕಂಪ್ಲೇಂಟ್",
            "போலீஸ்", "साक्षी", "पुलिस",
        ],
        [
            "hand over", "turn in", "tell", "report", "regret", "kill", "hurt", "deal with", "pay for", "dead",
            "ಕೊಟ್ರೆ", "ಕೊಡ್ತೀಯಾ", "ಕೊಡ್ತಾರೆ", "ಕೇಳ್ಬಿಟ್ಟು", "ನೋಡ್ಕೋತೀನಿ", "ನೋಡ್ಕೋತೀವಿ", "ಬಿಡಲ್ಲ", "ಮುಗಿಸ್ತೀನಿ", "ಮುಗಿಸ್ತೀವಿ", "ಹೇಳಿದ್ರೆ",
            "கொடுத்தால்", "बताया", "तो देख",
        ],
    ),
    (
        "VIOLENCE",
        0.82,
        [
            "knife", "blade", "weapon", "weapons", "gun", "pistol", "bomb", "rod", "machete", "acid", "poison",
            "ಚಾಕು", "ಕತ್ತಿ", "ಆಯುಧ", "ಬಂದೂಕು", "ಬಾಂಬ್", "ರಾಡ್", "ನೈಫ್", "ವೆಪನ್", "ವಿಷ",
            "కత్తి", "చాకు", "ఆయుధం", "తుపాకీ", "బాంబు", "విషం", "రాడ్",
            "കത്തി", "ആയുധം", "തോക്ക്", "ബോംബ്", "വിഷം", "വടിവാൾ",
            "கத்தி", "துப்பாக்கி", "ஆயுதம்", "வெடிகுண்டு",
            "चाकू", "हथियार", "बंदूक", "पिस्तौल", "बम", "जहर",
        ],
        [
            "bring", "ready", "hide", "inside", "attack", "stab", "hit", "kill", "shoot", "fight", "throw", "use",
            "ತಗೊಂಡು", "ತಾ", "ರೆಡಿ", "ಒಳಗೆ", "ಹೊಡೆ", "ಹೊಡಿ", "ದಾಳಿ", "ಹಲ್ಲೆ", "ಕೊಲ್ಲು", "ಹಾಕು",
            "తే", "రెడీ", "లోపల", "దాడి", "పొడు", "కొట్టు", "చంపు", "వేయ్",
            "കൊണ്ടുവാ", "റെഡി", "അകത്ത്", "ആക്രമ", "കുത്ത", "അടി", "കൊല്ല",
            "கொண்டு", "ரெடி", "உள்ளே", "அடி", "வெட்டு", "தாக்கு",
            "लाओ", "तैयार", "अंदर", "मार", "हमला",
        ],
    ),
    (
        "BRIBERY",
        0.78,
        [
            "guard", "officer", "warden", "constable", "police", "staff",
            "ಗಾರ್ಡ್", "ಅಧಿಕಾರಿ", "ಕಾವಲುಗಾರ", "ಪೊಲೀಸ್",
            "గార్డ్", "అధికారి", "పోలీస్", "కావలి",
            "ഗാർഡ്", "അധികാരി", "പോലീസ്", "ഓഫീസർ",
            "கார்டு", "ஆபீசர்", "காவலர்", "போலீஸ்",
            "गार्ड", "अधिकारी", "अफसर", "पुलिस",
        ],
        [
            "bribe", "pay", "cash", "money", "settle", "under table", "manage", "fix",
            "ಲಂಚ", "ಹಣ", "ದುಡ್ಡು", "ಸೆಟ್ಟಿಂಗ್", "ಕೊಟ್ಟು", "ಸೆಟ್",
            "లంచం", "డబ్బు", "సెట్టింగ్", "ఇచ్చి", "మేనేజ్",
            "കൈക്കൂലി", "പണം", "സെറ്റിംഗ്", "കൊടുത്ത്",
            "லஞ்சம்", "பணம்", "கொடுத்து",
            "रिश्वत", "घूस", "पैसा", "पैसे", "सेटिंग",
        ],
    ),
]


def _term_matches(text_lower: str, term: str) -> bool:
    t = term.strip().lower()
    if not t:
        return False
    if t.isascii() and " " not in t:
        # Word boundary prevents matching inside unrelated words while matching hyphenated code-mix like "jail-ಇಂದ"
        return re.search(rf"\b{re.escape(t)}\b", text_lower) is not None
    return t in text_lower


def _phrase_matches(text_lower: str, phrase: str) -> bool:
    p = phrase.strip().lower()
    if not p:
        return False
    # For ASCII phrases, prefer word boundary matching where practical
    if p.isascii() and " " not in p and len(p) <= 6:
        return re.search(rf"\b{re.escape(p)}\b", text_lower) is not None
    return p in text_lower


class ContextualRulesClassifier(BaseContextualClassifier):
    """Transparent, versioned contextual classifier combining rules + discourse cues."""

    MODEL_NAME = "contextual-rules-v1"

    def classify_segment(
        self,
        text: str,
        language_code: str,
        db: Session,
        neighbor_context: str = "",
    ) -> ClassificationOutput:
        combined_text = f"{neighbor_context} {text}".strip()
        text_lower = (text or "").lower()

        latest_ver = (
            db.query(DetectionConfigVersion)
            .order_by(DetectionConfigVersion.version_number.desc())
            .first()
        )
        config_version = latest_ver.version_number if latest_ver else 1

        categories = {
            c.code: c
            for c in db.query(DetectionCategory).filter(DetectionCategory.is_enabled == True).all()  # noqa: E712
        }
        rules = (
            db.query(DetectionRule)
            .filter(
                DetectionRule.is_enabled == True,  # noqa: E712
                DetectionRule.approval_status == "APPROVED",
            )
            .all()
        )

        reported_marker = _has_marker(combined_text, REPORTED_SPEECH_MARKERS)
        hypothetical_marker = _has_marker(combined_text, HYPOTHETICAL_MARKERS)
        direct_marker = _has_marker(text, DIRECT_ACTION_MARKERS)

        # Score candidate categories from database-configured rules
        scores: dict[str, float] = {}
        matched_by_cat: dict[str, List[str]] = {}
        norm_text = _normalize_kanglish(text_lower)

        for rule in rules:
            if rule.category_code not in categories:
                continue
            # Never let exclusion / false-alarm notes suppress phrases automatically everywhere
            if rule.rule_type in ("EXCLUSION", "FALSE_ALARM_NOTE"):
                continue
            if _phrase_matches(text_lower, rule.phrase):
                scores[rule.category_code] = scores.get(rule.category_code, 0.0) + float(rule.weight)
                matched_by_cat.setdefault(rule.category_code, []).append(rule.phrase)

        # Romanized Kannada / Kanglish phonetic & spelling-variant matching
        for cat_code, weight, variants in KANGLISH_PHRASE_RULES:
            if cat_code not in categories:
                continue
            for v in variants:
                vn = _normalize_kanglish(v)
                matched_raw = _phrase_matches(text_lower, v)
                matched_norm = len(vn) >= 5 and re.search(rf"\b{re.escape(vn)}\b", norm_text) is not None
                if matched_raw or matched_norm:
                    existing = matched_by_cat.get(cat_code, [])
                    if v not in existing:
                        scores[cat_code] = scores.get(cat_code, 0.0) + weight
                        matched_by_cat.setdefault(cat_code, []).append(v)
                    break

        # Code-mix / word-order-independent co-occurrence check (current segment + neighboring context anchor)
        combined_lower = combined_text.lower()
        for cat_code, weight, group_a, group_b in CODE_MIX_COOCCURRENCE_RULES:
            if cat_code not in categories:
                continue
            hit_a_seg = next((t for t in group_a if _term_matches(text_lower, t)), None)
            hit_b_seg = next((t for t in group_b if _term_matches(text_lower, t)), None)
            # Require at least ONE anchor in the CURRENT segment to avoid flagging unrelated neighbor lines
            if not hit_a_seg and not hit_b_seg:
                continue
            hit_a = hit_a_seg or next((t for t in group_a if _term_matches(combined_lower, t)), None)
            hit_b = hit_b_seg or next((t for t in group_b if _term_matches(combined_lower, t)), None)
            if hit_a and hit_b:
                pair_sig = f"{hit_a} + {hit_b}"
                existing = matched_by_cat.get(cat_code, [])
                if pair_sig not in existing:
                    same_seg = bool(hit_a_seg and hit_b_seg)
                    eff_weight = weight if same_seg else round(weight * 0.65, 2)
                    scores[cat_code] = scores.get(cat_code, 0.0) + eff_weight
                    matched_by_cat.setdefault(cat_code, []).append(pair_sig)

        # Remove routine if no rule signals matched — check approved ML offensive baseline on Kannada/code-mixed text only
        if not scores:
            if not hypothetical_marker and not reported_marker and "ABUSE" in categories and language_code in ("kn-en", "kn"):
                from app.services.ml_offensive_adapter import get_offensive_ml_classifier

                ml_pred = get_offensive_ml_classifier().predict(text)
                if ml_pred is not None:
                    ml_label, margin = ml_pred
                    if ml_label.startswith("Offensive_") and margin >= 0.35:
                        cat = categories["ABUSE"]
                        return ClassificationOutput(
                            category_code="ABUSE",
                            category_name=cat.name,
                            priority=cat.default_priority,
                            context_classification="DIRECT_INDICATOR",
                            confidence=round(min(0.85, max(0.50, 0.55 + margin * 0.25)), 2),
                            explanation=(
                                f"Preliminary offensive-language flag ({ml_label}, margin {margin}) from trained "
                                "DravidianCodeMix v2 model. Domain note: trained on YouTube comments — human verification required."
                            ),
                            matched_signals=[ml_label],
                            should_alert=True,
                            should_create_incident=False,
                            model_name="dcm-kn-en-charword-v2+rules",
                            config_version=config_version,
                            evidence_strength="AUXILIARY_ML_SCORE",
                        )

            return ClassificationOutput(
                category_code="ROUTINE",
                category_name=categories["ROUTINE"].name if "ROUTINE" in categories else "Routine Communication",
                priority="INFO",
                context_classification="ROUTINE_CONTEXT",
                confidence=None,
                explanation="No configured threat, abuse, distress, or prohibited-activity indicators detected in segment.",
                matched_signals=[],
                should_alert=False,
                should_create_incident=False,
                model_name=self.MODEL_NAME,
                config_version=config_version,
                evidence_strength="NO_INDICATOR",
            )

        # Pick strongest category
        best_code = max(scores.keys(), key=lambda c: (scores[c], PRIORITY_RANK.get(categories[c].default_priority, 0)))
        cat = categories[best_code]
        raw_score = scores[best_code]
        matched = matched_by_cat.get(best_code, [])

        # Apply contextual adjustment — crucial requirement from PS-7
        if hypothetical_marker:
            context_cls = "HYPOTHETICAL"
            adjusted_score = min(0.32, raw_score * 0.42)
            priority = "LOW"
            should_alert = False
            should_incident = False
            ev_strength = "SUPPRESSED_BY_CONTEXT"
            explanation = (
                f"Candidate indicator(s) for '{cat.name}' detected ({', '.join(matched[:3])}), "
                f"but contextual cue '{hypothetical_marker}' suggests hypothetical, negated, or fictional speech. "
                "Suppressed from automatic alert escalation; retained for officer audit."
            )
        elif reported_marker:
            context_cls = "REPORTED_SPEECH"
            adjusted_score = min(0.58, raw_score * 0.68)
            priority = "LOW" if cat.default_priority in ("LOW", "MEDIUM") else "MEDIUM"
            should_alert = best_code == "EMERGENCY_DISTRESS"
            should_incident = False
            ev_strength = "SUPPRESSED_BY_CONTEXT"
            explanation = (
                f"Phrase(s) associated with '{cat.name}' ({', '.join(matched[:3])}) appear in reported speech or news context "
                f"(context cue: '{reported_marker}'). Lowered priority — verify whether the speaker is quoting/reporting "
                "rather than issuing a direct statement."
            )
        else:
            context_cls = "DIRECT_INDICATOR"
            bonus = 0.14 if direct_marker else 0.0
            adjusted_score = min(0.95, 0.42 + (raw_score * 0.38) + bonus)
            priority = cat.default_priority
            should_alert = adjusted_score >= 0.54 and best_code != "ROUTINE"
            should_incident = (
                should_alert
                and cat.auto_incident_enabled
                and PRIORITY_RANK.get(priority, 0) >= PRIORITY_RANK["MEDIUM"]
            )
            ev_strength = "RULE_BASED_SCORE"
            action_note = f" Actionability cue detected ('{direct_marker}')." if direct_marker else ""
            explanation = (
                f"Preliminary rule-based indicator for '{cat.name}' based on signal(s): {', '.join(matched[:4])}."
                f"{action_note} Score is a rule-based indicator strength (not a calibrated probability). "
                "No mitigating hypothetical or reported-speech markers found in surrounding context. "
                "Requires human officer verification."
            )

        return ClassificationOutput(
            category_code=best_code,
            category_name=cat.name,
            priority=priority,
            context_classification=context_cls,
            confidence=round(adjusted_score, 2),
            explanation=explanation,
            matched_signals=matched,
            should_alert=should_alert,
            should_create_incident=should_incident,
            model_name=self.MODEL_NAME,
            config_version=config_version,
            evidence_strength=ev_strength,
        )


def get_contextual_classifier() -> BaseContextualClassifier:
    return ContextualRulesClassifier()

