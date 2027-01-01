"""TrajectoryFollower: frames of a growing LAMMPS dump, each once and only whole."""

from __future__ import annotations

from pathlib import Path
from typing import ClassVar

import molpy as mp
import numpy as np
import pytest
from molvis import cli
from molvis.follow import TrajectoryFollower, TrajectoryRewritten

N_ATOMS = 3


def dump_frame(step: int) -> str:
    rows = "".join(
        f"{i + 1} 1 O {step + 0.125:.3f} {i + 0.5:.3f} {i + 1.75:.3f}\n"
        for i in range(N_ATOMS)
    )
    return (
        f"ITEM: TIMESTEP\n{step}\nITEM: NUMBER OF ATOMS\n{N_ATOMS}\n"
        "ITEM: BOX BOUNDS pp pp pp\n0 10\n0 10\n0 10\n"
        f"ITEM: ATOMS id type element x y z\n{rows}"
    )


def xs(frames: list) -> list[float]:
    return [float(np.asarray(f["atoms"]["x"])[0]) for f in frames]


def test_frames_are_handed_out_once_as_the_file_grows(tmp_path: Path) -> None:
    path = tmp_path / "run.lammpstrj"
    follower = TrajectoryFollower(path)
    assert list(follower.poll()) == []  # not written yet

    path.write_text(dump_frame(0) + dump_frame(1))
    assert xs(list(follower.poll())) == [0.125, 1.125]
    assert list(follower.poll()) == []  # nothing new

    with path.open("a") as fh:
        fh.write(dump_frame(2))
    assert xs(list(follower.poll())) == [2.125]
    assert follower.frames_read == 3


def test_closed_poll_resumes_on_an_unchanged_dump(tmp_path: Path) -> None:
    path = tmp_path / "run.lammpstrj"
    path.write_text(dump_frame(10) + dump_frame(20) + dump_frame(30))
    follower = TrajectoryFollower(path)

    first = follower.poll()
    assert next(first).meta["timestep"] == 10
    first.close()
    assert follower.frames_read == 1
    assert [f.meta["timestep"] for f in follower.poll()] == [20, 30]
    assert list(follower.poll()) == []
    assert follower.frames_read == 3


def test_resumed_poll_waits_for_a_partial_last_line(tmp_path: Path) -> None:
    path = tmp_path / "run.dump"
    torn = dump_frame(2)
    path.write_text(dump_frame(0) + dump_frame(1) + torn[:-3])
    follower = TrajectoryFollower(path)

    first = follower.poll()
    assert next(first).meta["timestep"] == 0
    assert [f.meta["timestep"] for f in follower.poll()] == [1]
    assert list(first) == []  # the later poll already handed out frame 1
    assert list(follower.poll()) == []
    assert follower.frames_read == 2

    with path.open("a") as fh:
        fh.write(torn[-3:] + dump_frame(3))
    assert [f.meta["timestep"] for f in follower.poll()] == [2, 3]
    assert follower.frames_read == 4


def test_a_frame_still_being_written_waits_for_the_next_poll(tmp_path: Path) -> None:
    path = tmp_path / "run.lammpstrj"
    whole, torn = dump_frame(0), dump_frame(1)
    cut = torn.index("2 1 O")  # header and first atom row only
    path.write_text(whole + torn[:cut])
    follower = TrajectoryFollower(path)
    assert xs(list(follower.poll())) == [0.125]

    path.write_text(whole + torn)
    assert xs(list(follower.poll())) == [1.125]


def test_a_line_cut_inside_a_number_is_not_parsed(tmp_path: Path) -> None:
    # "… 3.750" cut to "… 3.7": a whole token count, a wrong value
    path = tmp_path / "run.lammpstrj"
    text = dump_frame(0)
    path.write_text(text[:-3])
    follower = TrajectoryFollower(path)
    assert list(follower.poll()) == []

    path.write_text(text)
    (frame,) = follower.poll()
    assert float(np.asarray(frame["atoms"]["z"])[-1]) == pytest.approx(3.75)


def test_a_torn_frame_before_the_last_is_an_error() -> None:
    class Reader:
        def __init__(self, _data: bytes) -> None:
            pass

        def __len__(self) -> int:
            return 2

        def __getitem__(self, index: int) -> object:
            raise ValueError("Unexpected EOF")

    follower = TrajectoryFollower(Path(__file__), reader=Reader)
    with pytest.raises(ValueError, match="Unexpected EOF"):
        list(follower.poll())


def test_a_rewritten_file_is_reported(tmp_path: Path) -> None:
    path = tmp_path / "run.lammpstrj"
    path.write_text(dump_frame(0) + dump_frame(1))
    follower = TrajectoryFollower(path)
    list(follower.poll())
    path.write_text(dump_frame(0))
    with pytest.raises(TrajectoryRewritten, match="rewritten"):
        list(follower.poll())


def test_shortening_the_unconsumed_tail_is_reported(tmp_path: Path) -> None:
    path = tmp_path / "run.dump"
    path.write_text(dump_frame(0) + dump_frame(1) + dump_frame(2))
    follower = TrajectoryFollower(path)
    first = follower.poll()
    next(first)
    first.close()

    path.write_text(dump_frame(0) + dump_frame(1))
    with pytest.raises(TrajectoryRewritten, match="shrank"):
        list(follower.poll())


class CountingReader:
    """molpy's dump reader, recording the bytes each poll hands it."""

    seen: ClassVar[list[int]] = []

    def __init__(self, data: bytes) -> None:
        CountingReader.seen.append(len(data))
        self._inner = mp.io.lammps.LammpsDumpReader(data)

    def __len__(self) -> int:
        return len(self._inner)

    def __getitem__(self, index: int) -> object:
        return self._inner[index]


def test_a_poll_reads_only_what_follows_the_frames_handed_out(tmp_path: Path) -> None:
    path = tmp_path / "run.lammpstrj"
    CountingReader.seen = []
    follower = TrajectoryFollower(path, reader=CountingReader)
    whole, torn = dump_frame(1), dump_frame(2)
    # Bytes, not text: the count below must not depend on the platform's
    # newline ("\r\n" on Windows).
    path.write_bytes((dump_frame(0) + whole + torn[: torn.index("2 1 O")]).encode())
    assert xs(list(follower.poll())) == [0.125, 1.125]

    with path.open("ab") as fh:
        fh.write((torn[torn.index("2 1 O") :] + dump_frame(3)).encode())
    assert xs(list(follower.poll())) == [2.125, 3.125]
    # the second poll parsed the torn frame and the new one, not frames 0-1
    assert CountingReader.seen[-1] == len((torn + dump_frame(3)).encode())
    assert follower.frames_read == 4


def test_a_restart_that_outgrew_the_old_file_between_polls_is_reported(
    tmp_path: Path,
) -> None:
    path = tmp_path / "run.lammpstrj"
    path.write_text(dump_frame(0))
    follower = TrajectoryFollower(path)
    assert xs(list(follower.poll())) == [0.125]
    # a restarted run from another step, already longer than the old file
    path.write_text(dump_frame(500) + dump_frame(501))
    with pytest.raises(TrajectoryRewritten, match="different start"):
        list(follower.poll())


def test_a_file_replaced_by_another_is_reported(tmp_path: Path) -> None:
    path = tmp_path / "run.lammpstrj"
    path.write_text(dump_frame(0))
    follower = TrajectoryFollower(path)
    list(follower.poll())
    replacement = tmp_path / "new.lammpstrj"
    replacement.write_text(dump_frame(0) + dump_frame(1))
    replacement.replace(path)
    with pytest.raises(TrajectoryRewritten, match="replaced"):
        list(follower.poll())


@pytest.mark.parametrize("name", ["run.xyz", "run.extxyz", "run.pdb"])
def test_follow_refuses_a_file_that_is_not_a_lammps_dump(
    tmp_path: Path, name: str, capsys: pytest.CaptureFixture[str]
) -> None:
    assert cli.main(["stage", str(tmp_path / name), "--follow"]) == 1
    assert "--follow reads LAMMPS dumps" in capsys.readouterr().out
