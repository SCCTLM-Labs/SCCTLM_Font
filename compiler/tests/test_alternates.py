from types import SimpleNamespace

import vietnamese_features


class _Font:
    def __init__(self, names, features=""):
        self._names = names
        self.features = SimpleNamespace(text=features)

    def keys(self):
        return self._names


def test_alternates_become_stylistic_sets():
    font = _Font(["A", "A.ss02", "a", "a.ss01", "a.ss02", "b.ss01"])
    assert vietnamese_features.inject_alternate_features(font) == ["ss01", "ss02", "salt"]
    text = font.features.text
    assert "sub a by a.ss01;" in text
    assert "sub A by A.ss02;" in text
    assert "sub a from [a.ss01 a.ss02];" in text
    # "b" is not drawn, so its alternate has nothing to replace.
    assert "b.ss01" not in text


def test_fonts_without_alternates_are_untouched():
    font = _Font(["a", "b"], "feature liga { sub a b by a; } liga;")
    assert vietnamese_features.inject_alternate_features(font) == []
    assert font.features.text == "feature liga { sub a b by a; } liga;"
