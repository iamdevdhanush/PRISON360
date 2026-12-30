"""Non-destructive cross-script search term expansion for code-mixed transcripts.

Stored transcripts are NEVER altered. Query terms are expanded at search time so
e.g. searching 'ಜೈಲ್' also matches 'jail', and searching 'escape' also matches 'ತಪ್ಪಿಸ'/'भाग'.
"""

from __future__ import annotations

from typing import List, Set

# Each group holds semantically equivalent tokens across English, Kannada (native + romanised),
# Telugu, Malayalam, Tamil, and Hindi (native + romanised) commonly mixed by Sarvam AI codemix mode.
CROSS_SCRIPT_GROUPS: List[List[str]] = [
    ["jail", "prison", "ಜೈಲ್", "ಜೈಲು", "jailu", "జైలు", "జైల్", "ജയിൽ", "ജയിലിൽ", "ஜெயில்", "சிறை", "जेल"],
    ["wall", "fence", "ಗೋಡೆ", "gode", "గోడ", "മതിൽ", "சுவர்", "दीवार"],
    ["escape", "jump", "flee", "ತಪ್ಪಿಸ", "ಪಾರಾಗ", "ಜಂಪ್", "ಹಾರ", "tappis", "తప్పించు", "దూకు", "పారిపో", "രക്ഷപ്പെട", "ചാട", "தப்பி", "குதி", "भाग", "फरार", "फांद"],
    ["car", "vehicle", "ಕಾರು", "ಕಾರ್", "gaadi", "కారు", "బండి", "കാർ", "വണ്ടി", "கார்", "வண்டி", "गाड़ी"],
    ["bike", "ಬೈಕ್", "బైక్", "ബൈക്ക്", "பைக்", "बाइक"],
    ["gate", "ಗೇಟ್", "గేట్", "ഗേറ്റ്", "கேட்", "गेट"],
    ["horn", "signal", "ಹಾರ್ನ್", "ಸಿಗ್ನಲ್", "హార్న్", "సిగ్నల్", "ഹോൺ", "സിഗ്നൽ", "ஹார்ன்", "சிக்னல்", "हॉर्न", "सिग्नल"],
    ["phone", "mobile", "ಫೋನ್", "ಮೊಬೈಲ್", "ఫోన్", "మొబైల్", "ഫോൺ", "മൊബൈൽ", "போன்", "மொபைல்", "फोन", "मोबाइल"],
    ["sim", "ಸಿಮ್", "సిమ్", "സിം", "சிம்", "सिम"],
    ["knife", "blade", "weapon", "ಚಾಕು", "ಕತ್ತಿ", "ಆಯುಧ", "chaaku", "కత్తి", "చాకు", "ఆయుధం", "കത്തി", "ആയുധം", "கத்தி", "ஆயுதம்", "चाकू", "हथियार"],
    ["bribe", "money", "cash", "ಲಂಚ", "ಹಣ", "ದುಡ್ಡು", "lancha", "లంచం", "డబ్బు", "കൈക്കൂലി", "പണം", "லஞ்சம்", "பணம்", "रिश्वत", "पैसे"],
    ["kill", "murder", "ಕೊಲ್ಲು", "ಕೊಲ್ಲ", "kollu", "చంపు", "చంపేస్తా", "കൊല്ല", "കൊല്ലും", "கொல்லு", "கொலை", "मार", "जान से"],
    ["lawyer", "advocate", "ವಕೀಲ", "vakeel", "లాయర్", "వకీల్", "വക്കീൽ", "வக்கீல்", "वकील"],
    ["court", "ಕೋರ್ಟ್", "కోర్టు", "കോടതി", "கோர்ட்", "कोर्ट"],
    ["tomorrow", "ನಾಳೆ", "naale", "రేపు", "നാളെ", "நாளை", "कल"],
    ["tonight", "night", "ರಾತ್ರಿ", "raatri", "రాత్రి", "രാത്രി", "ராத்திரி", "रात"],
    ["guard", "officer", "police", "ಗಾರ್ಡ್", "ಅಧಿಕಾರಿ", "ಪೊಲೀಸ್", "గార్డ్", "పోలీస్", "അധികാരി", "ഗാർഡ്", "പോലീസ്", "கார்டு", "போலீஸ்", "गार्ड", "पुलिस"],
    ["ready", "ರೆಡಿ", "ಸಿದ್ಧ", "రెడీ", "సిద్ధం", "റെഡി", "തയ്യാർ", "ரெடி", "तैयार"],
]


def expand_search_terms(query: str) -> List[str]:
    """Return original query plus safe cross-script equivalents (deduplicated, order preserved)."""
    raw = (query or "").strip()
    if not raw:
        return []
    lowered = raw.lower()
    terms: List[str] = [raw]
    seen: Set[str] = {lowered}

    # Only expand single tokens or short phrases so complex multi-word exact searches stay tight
    if len(lowered.split()) <= 2:
        for group in CROSS_SCRIPT_GROUPS:
            norm_group = [t.lower() for t in group]
            if any(lowered == g or (len(lowered) >= 3 and lowered in g) or (len(g) >= 3 and g in lowered) for g in norm_group):
                for alias in group:
                    al = alias.lower()
                    if al not in seen:
                        seen.add(al)
                        terms.append(alias)
    return terms

