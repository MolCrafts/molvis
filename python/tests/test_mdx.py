from __future__ import annotations

import pytest
from markdown import Markdown
from molvis.mdx import molvis_fence, molvis_gallery_fence


def render(source: str) -> str:
    md = Markdown(
        extensions=["attr_list", "pymdownx.superfences"],
        extension_configs={
            "pymdownx.superfences": {
                "custom_fences": [
                    {"name": "molvis", "class": "molvis", "format": molvis_fence},
                    {
                        "name": "molvis-gallery",
                        "class": "molvis-gallery",
                        "format": molvis_gallery_fence,
                    },
                ]
            }
        },
    )
    return md.convert(source)


def test_molvis_fence_emits_viewer_and_escaped_inline_source():
    html = render(
        '```molvis {format="xyz" modes="view edit" controls="view trajectory"}\n'
        "2\nwater & ions\nH 0 0 0\nO <1 0 0\n```"
    )
    assert '<molvis-viewer format="xyz" modes="view edit"' in html
    assert "<template data-molvis-source>" in html
    assert "water &amp; ions" in html
    assert "O &lt;1 0 0" in html


@pytest.mark.parametrize(
    "attrs, message",
    [
        ({}, "requires format"),
        ({"format": "bogus"}, "Unsupported molvis format"),
        ({"format": "pdb", "modes": "edit"}, 'must include "view"'),
        ({"format": "pdb", "controls": "view bogus"}, "Unknown molvis control"),
    ],
)
def test_molvis_fence_rejects_invalid_configuration(attrs, message):
    with pytest.raises(ValueError, match=message):
        molvis_fence("ATOM", "molvis", "molvis", {}, None, attrs=attrs)


def test_molvis_gallery_fence_emits_shared_engine_component():
    html = render(
        '```molvis-gallery {format="xyz" representations="flat spacefill" '
        'rotation-speed="0.06"}\n'
        "2\nH2 & molecule\nH 0 0 0\nH 0 0 1\n```"
    )
    assert '<molvis-style-gallery format="xyz"' in html
    assert 'representations="flat spacefill"' in html
    assert "<template data-molvis-source>" in html
    assert "H2 &amp; molecule" in html


def test_molvis_gallery_fence_supports_remote_source_without_inline_html():
    html = molvis_gallery_fence(
        "",
        "molvis-gallery",
        "molvis-gallery",
        {},
        None,
        attrs={"src": "../assets/aspirin.sdf", "format": "sdf"},
    )
    assert 'src="../assets/aspirin.sdf"' in html
    assert "<template" not in html


@pytest.mark.parametrize(
    "source, attrs, message",
    [
        ("", {}, "requires src or inline"),
        ("ATOM", {}, "requires format"),
        ("ATOM", {"src": "aspirin.sdf", "format": "sdf"}, "either src or inline"),
        (
            "ATOM",
            {"format": "sdf", "representations": "flat bogus"},
            "Unknown molvis representation",
        ),
        ("ATOM", {"format": "sdf", "rotation-speed": "-1"}, "must be non-negative"),
    ],
)
def test_molvis_gallery_fence_rejects_invalid_configuration(source, attrs, message):
    with pytest.raises(ValueError, match=message):
        molvis_gallery_fence(
            source,
            "molvis-gallery",
            "molvis-gallery",
            {},
            None,
            attrs=attrs,
        )


def test_molvis_fence_loads_a_file_without_format_or_template():
    html = render(
        """```molvis {src='a.pdb?chain=A&label="helix"' #sample .wide}

```"""
    )
    assert '<molvis-viewer src="a.pdb?chain=A&amp;label=&quot;helix&quot;"' in html
    assert 'class="molvis wide"' in html
    assert 'id="sample"' in html
    assert "format=" not in html
    assert "<template" not in html


@pytest.mark.parametrize(
    "attrs, body, message",
    [
        ('src="a.pdb" format="pdb"', "ATOM", "either src or inline"),
        ('format="pdb"', "", "requires src or inline"),
        ('src="  "', "  ", "requires src or inline"),
        ('src="a.pdb" format="bogus"', "", "Unsupported molvis format"),
        ('src="a.pdb" controls="bogus"', "", "Unknown molvis control"),
    ],
)
def test_molvis_fence_reports_invalid_sources_in_markdown(attrs, body, message):
    with pytest.raises(ValueError, match=message):
        render(f"```molvis {{{attrs}}}\n{body}\n```")


@pytest.mark.parametrize("fence", ["molvis", "molvis-gallery"])
@pytest.mark.parametrize("format_name", ["dcd", "trr", "xtc"])
def test_binary_formats_require_a_file(fence, format_name):
    with pytest.raises(ValueError, match=rf"{format_name}.*use src"):
        render(f'```{fence} {{format="{format_name}"}}\ntrajectory\n```')
    html = render(f'```{fence} {{src="trajectory" format="{format_name}"}}\n```')
    assert f'src="trajectory" format="{format_name}"' in html
    assert "<template" not in html


@pytest.mark.parametrize(
    "width, height",
    [("100%", "420px"), (".5em", "24.5rem"), ("80vw", "50vh"), ("0", "10cm")],
)
def test_molvis_fence_preserves_dimensions_and_background(width, height):
    attrs = f'width="{width}" height="{height}" background="#aBcDEF80"'
    html = render(f'```molvis {{format="xyz" {attrs}}}\n1\nH\nH 0 0 0\n```')
    assert attrs in html


@pytest.mark.parametrize(
    "attribute, value",
    [
        ("width", "wide"),
        ("width", "64"),
        ("height", "-5px"),
        ("height", "12px; color:red"),
        ("height", "5pxt"),
    ],
)
def test_molvis_fence_names_invalid_dimensions(attribute, value):
    with pytest.raises(ValueError) as error:
        render(f'```molvis {{src="a.pdb" {attribute}="{value}"}}\n```')
    assert attribute in str(error.value)
    assert value in str(error.value)


@pytest.mark.parametrize("fence", ["molvis", "molvis-gallery"])
def test_fences_validate_background_like_stage(fence):
    html = render(f'```{fence} {{src="a.pdb" background="a0B1c2"}}\n```')
    assert 'background="a0B1c2"' in html
    with pytest.raises(ValueError, match="background.*#12345g"):
        render(f'```{fence} {{src="a.pdb" background="#12345g"}}\n```')


@pytest.mark.parametrize(
    "attribute, value, valid",
    [
        ("height", "calc(100vh - 64px)", True),
        ("width", "min(100%, 60rem)", True),
        ("height", "max(20em, 40vh)", True),
        ("width", "clamp(20rem, 60vw, 48rem)", True),
        ("height", "-0px", True),
        ("width", "0e0", True),
        ("height", "-0.1px", False),
        ("width", "1e0", False),
        ("height", "calc(100vh - )", False),
        ("width", "min(100%, 2s)", False),
        ("height", "max(20em, wide)", False),
        ("width", "clamp(20rem, 60vw)", False),
    ],
)
def test_molvis_fence_css_calculations_and_zero_lengths(attribute, value, valid):
    attrs = {"format": "xyz", attribute: value}
    source = "1\nH\nH 0 0 0"
    if valid:
        html = molvis_fence(source, "molvis", "molvis", {}, None, attrs=attrs)
        assert f'{attribute}="{value}"' in html
    else:
        with pytest.raises(ValueError) as error:
            molvis_fence(source, "molvis", "molvis", {}, None, attrs=attrs)
        assert attribute in str(error.value)
        assert value in str(error.value)
