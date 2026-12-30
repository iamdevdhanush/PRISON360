"""Tests for Telugu (te), Malayalam (ml), Tamil (ta), and code-mixed detection."""

from app.core.database import Base, SessionLocal, engine
from app.db_seed import seed_database
from app.services.contextual_classifier import get_contextual_classifier
from app.services.language_id import identify_segment_language
from app.services.search_utils import expand_search_terms


def test_south_indian_script_and_codemix_identification():
    assert identify_segment_language("రేపు రాత్రి కారు రెడీగా ఉంచు").code == "te"
    assert identify_segment_language("జైలు wall నుండి jump అవుదాం").code == "te-en"
    assert identify_segment_language("നാളെ രാത്രി വണ്ടി റെഡിയായിരിക്കൂ").code == "ml"
    assert identify_segment_language("ജയിൽ gate outside car ready ആണ്").code == "ml-en"
    assert identify_segment_language("நாளைக்கு காரில் வெளியே போலாம்").code == "ta"
    assert identify_segment_language("ஜெயில் gate near jump").code == "ta-en"
    assert identify_segment_language("ಅಣ್ಣ ನಾನು ಚೆನ್ನಾಗಿದ್ದೇನೆ").code == "kn"
    assert identify_segment_language("kal raat ko milna bhai").code == "hi"
    assert identify_segment_language("Please send the bail papers tomorrow").code == "en"


def test_cross_script_search_expansion():
    jail_terms = expand_search_terms("jail")
    assert "ಜೈಲ್" in jail_terms
    assert "జైలు" in jail_terms
    assert "ജയിൽ" in jail_terms
    assert "சிறை" in jail_terms
    assert "जेल" in jail_terms

    escape_terms = expand_search_terms("escape")
    assert "తప్పించు" in escape_terms
    assert "രക്ഷപ്പെട" in escape_terms
    assert "தப்பி" in escape_terms


def test_multilingual_detection_and_context_suppression():
    Base.metadata.create_all(bind=engine)
    db = SessionLocal()
    try:
        seed_database(db)
        clf = get_contextual_classifier()

        # Direct threats / escapes across TE, ML, TA should flag and alert
        te_threat = clf.classify_segment("వాడిని రేపు చంపేస్తాను ఎవరికీ చెప్పకు", "te", db)
        assert te_threat.category_code == "THREAT"
        assert te_threat.context_classification == "DIRECT_INDICATOR"
        assert te_threat.should_alert is True

        te_escape = clf.classify_segment("ఈ రాత్రి గోడ దూకు, బయట కారు రెడీగా ఉంచు", "te", db)
        assert te_escape.category_code in ("ESCAPE", "COORDINATED_ACTIVITY")
        assert te_escape.should_alert is True

        ml_escape = clf.classify_segment("ഇന്ന് രാത്രി മതിൽ ചാടി പുറത്ത് വണ്ടി റെഡി", "ml", db)
        assert ml_escape.category_code in ("ESCAPE", "COORDINATED_ACTIVITY")
        assert ml_escape.should_alert is True

        ml_threat = clf.classify_segment("അവനെ ഞാൻ കൊല്ലും ആരോടും പറയരുത്", "ml", db)
        assert ml_threat.category_code == "THREAT"
        assert ml_threat.should_alert is True

        ta_threat = clf.classify_segment("அவனை நாளைக்கு கொன்றுவேன்", "ta", db)
        assert ta_threat.category_code == "THREAT"
        assert ta_threat.should_alert is True

        # Mitigating context controls must NOT auto-alert
        te_movie = clf.classify_segment("ఆ సినిమాలో అతను చంపేస్తాను అని జోక్ చేశాడు", "te", db)
        assert te_movie.context_classification == "HYPOTHETICAL"
        assert te_movie.should_alert is False

        ml_reported = clf.classify_segment("അവൻ പറഞ്ഞു നാളെ കൊല്ലും എന്ന്, ഞാൻ പത്രത്തിൽ വായിച്ചു", "ml", db)
        assert ml_reported.context_classification == "REPORTED_SPEECH"
        assert ml_reported.should_alert is False

        # Benign controls stay ROUTINE
        benign_te = clf.classify_segment("అమ్మా ఆరోగ్యం జాగ్రత్తగా చూసుకో, వచ్చే వారం మాట్లాడతాను", "te", db)
        assert benign_te.category_code == "ROUTINE"
        assert benign_te.should_alert is False

        benign_ml = clf.classify_segment("അമ്മേ മരുന്ന് കൃത്യമായി കഴിക്കണം, ഞാൻ സുഖമാണ്", "ml", db)
        assert benign_ml.category_code == "ROUTINE"
        assert benign_ml.should_alert is False
    finally:
        db.close()
