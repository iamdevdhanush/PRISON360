"""Non-destructive cross-script search term expansion for code-mixed transcripts.

Stored transcripts are NEVER altered. Query terms are expanded at search time so
e.g. searching 'ಜೈಲ್' also matches 'jail', and searching 'escape' also matches 'ತಪ್ಪಿಸ'/'भाग'.
"""

from __future__ import annotations

from typing import List, Set

# Each group holds semantically equivalent tokens across English, Kannada (native + romanised),
# and Hindi (native + romanised) commonly mixed by Sarvam AI codemix mode.
CROSS_SCRIPT_GROUPS: List[List[str]] = [
    ["jail", "prison", "ಜೈಲ್", "ಜೈಲು", "jailu", "जेल"],
    ["wall", "fence", "ಗೋಡೆ", "gode", "दीवार"],
    ["escape", "jump", "flee", "ತಪ್ಪಿಸ", "ಪಾರಾಗ", "ಜಂಪ್", "ಹಾರ", "tappis", "भाग", "फरार", "फांद"],
    ["car", "vehicle", "ಕಾರು", "ಕಾರ್", "gaadi", "गाड़ी"],
    ["bike", "ಬೈಕ್", "बाइक"],
    ["gate", "ಗೇಟ್", "गेट"],
    ["horn", "signal", "ಹಾರ್ನ್", "ಸಿಗ್ನಲ್", "हॉर्न", "सिग्नल"],
    ["phone", "mobile", "ಫೋನ್", "ಮೊಬೈಲ್", "फोन", "मोबाइल"],
    ["sim", "ಸಿಮ್", "सिम"],
    ["knife", "blade", "weapon", "ಚಾಕು", "ಕತ್ತಿ", "ಆಯುಧ", "chaaku", "चाकू", "हथियार"],
    ["bribe", "money", "cash", "ಲಂಚ", "ಹಣ", "ದುಡ್ಡು", "lancha", "रिश्वत", "पैसे"],
    ["kill", "murder", "ಕೊಲ್ಲು", "ಕೊಲ್ಲ", "kollu", "मार", "जान से"],
    ["lawyer", "advocate", "ವಕೀಲ", "vakeel", "वकील"],
    ["court", "ಕೋರ್ಟ್", "कोर्ट"],
    ["tomorrow", "ನಾಳೆ", "naale", "कल"],
    ["tonight", "night", "ರಾತ್ರಿ", "raatri", "रात"],
    ["guard", "officer", "police", "ಗಾರ್ಡ್", "ಅಧಿಕಾರಿ", "ಪೊಲೀಸ್", "गार्ड", "पुलिस"],
    ["ready", "ರೆಡಿ", "ಸಿದ್ಧ", "तैयार"],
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

