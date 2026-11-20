"""
Builds apps/client/public/sounds from "The Free Firearm Sound Library"
(Ben Jaszczak, Brian Nelson, Kevin Heras, Matthew Nanney; CC0).

  npx tsx apps/client/scripts/render-synth-ref.ts assets-src/sounds/ref
  python -P apps/client/scripts/build-sounds.py "assets-src/sounds/ffsl/Prepared SFX Library" assets-src/sounds/ref apps/client/public/sounds

The library's "Prepared" files are 96 kHz / 24-bit stereo, two to four shots
per file, recorded "near" (dry, close) and "mid" (more range) in front of the
shooter. Every weapon has recordings (the synthesized Vanta shot stays as the automatic
fallback, AudioEngine uses it until the files decode or if one is missing):
  - local takes (what the shooter hears) come from the near recordings,
  - remote takes (other players) from the mid recordings,
each cut at its onset, high-passed, given a natural fade, loudness-matched (RMS over the
first 50 ms, through a soft limiter) to a per-gun level relative to the synthesized Vanta
reference (PLAY below: sniper and shotguns loudest, then rifle, SMG, pistol) and encoded
twice: Ogg Vorbis (sample-exact) and MP3 (for browsers without Vorbis). Where the limiter
cannot reach the level, the script prints the REC_GAIN trim for AudioEngine.ts.
Writes manifest.json for AudioEngine.

Needs numpy and soundfile (libsndfile >= 1.1 for Vorbis/MP3 encoding).
"""

import json
import os
import sys

import numpy as np
import soundfile as sf

SR = 48000

# weapon -> (local takes, remote takes); each take is (file, shot index[, speed]), shot index = n-th onset in
# the file; speed > 1 plays the cut faster (higher pitch): extra takes of an automatic gun so it never machine-guns
# the same two samples.
SHOTS = {
    # Vanta AR-9, 5.56 assault rifle: AR-15 (5.56x45).
    "vanta": (
        [("AR-15/D_32P.wav", 0), ("AR-15/D_32P.wav", 1), ("AR-15/D_32P.wav", 1, 1.07), ("AR-15/D_32P.wav", 0, 0.94)],
        [("AR-15/D_24P.wav", 0), ("AR-15/D_24P.wav", 1), ("AR-15/D_24P.wav", 1, 1.07), ("AR-15/D_24P.wav", 0, 0.94)],
    ),
    # Breaker DB-2, 12 ga double-barrel: Benelli Nova. The library has no double gun; two barrels = two different takes.
    "breaker": ([("Nova/O_21P.wav", 0), ("Nova/O_21P.wav", 1)], [("Nova/O_17P.wav", 0), ("Nova/O_17P.wav", 1)]),
    # Ravager A-8, 12 ga combat shotgun: Charles Daly 12 ga (a different, tighter-sounding gun from the Breaker).
    "ravager": ([("CD/H_21P.wav", 0), ("CD/H_21P.wav", 1)], [("CD/H_16P.wav", 0), ("CD/H_16P.wav", 1)]),
    # Lance SR-3, scoped bolt-action sniper rifle: Mosin Nagant 7.62x54R (Tikka's near take is 99 % sub-200 Hz
    # thud, Savage 10 .300 BLK is a short cartridge).
    "lance": ([("Mosin Nagant/M_21P.wav", 0), ("Mosin Nagant/M_21P.wav", 1), ("Mosin Nagant/M_21P.wav", 2), ("Mosin Nagant/M_21P.wav", 3)], [("Mosin Nagant/M_26P.wav", 0), ("Mosin Nagant/M_26P.wav", 1), ("Mosin Nagant/M_26P.wav", 2)]),
    # Sting P-4, 9 mm striker pistol: Walther PPQ 9 mm.
    "sting": ([("Walther PPQ/X_39P.wav", 0), ("Walther PPQ/X_39P.wav", 1), ("Walther PPQ/X_39P.wav", 2)], [("Walther PPQ/X_31P.wav", 0), ("Walther PPQ/X_31P.wav", 1)]),
    # Hornet SM-6, modern 9 mm SMG at 900 rpm: PPSh-41 (7.62x25 Tokarev), single shots: a sharper, brighter
    # crack than the MP40's, so the two SMGs read as different guns.
    "hornet": (
        [("PPSh/P_30P.wav", 0), ("PPSh/P_30P.wav", 1), ("PPSh/P_30P.wav", 2), ("PPSh/P_30P.wav", 3)],
        [("PPSh/P_16P.wav", 0), ("PPSh/P_16P.wav", 1), ("PPSh/P_16P.wav", 2), ("PPSh/P_16P.wav", 3)],
    ),
    # MP40, 9 mm open-bolt SMG at ~514 rpm: Carl Gustav M45 (9x19), single shots (not the burst files).
    "mp40": ([("Carl Gustav M45/G_31P.wav", 0), ("Carl Gustav M45/G_31P.wav", 1), ("Carl Gustav M45/G_31P.wav", 2)], [("Carl Gustav M45/G_20P.wav", 0), ("Carl Gustav M45/G_20P.wav", 1), ("Carl Gustav M45/G_20P.wav", 2)]),
}

# Kept length (s) after the onset, local / remote. The fast guns keep short takes: at 900 rpm a shot comes
# every 67 ms and the next one covers the tail.
SHAPE = {
    "vanta": (0.45, 0.65),
    "breaker": (0.62, 0.8),
    "ravager": (0.55, 0.75),
    "lance": (0.7, 0.9),
    "sting": (0.4, 0.6),
    "hornet": (0.3, 0.45),
    "mp40": (0.38, 0.55),
}
# Target level as played, [own shot, other players], dB relative to the synthesized Vanta (RMS of the first
# 50 ms). Order: sniper and shotguns, rifle, SMG, pistol. The Vanta sits 0.5-1 dB under its synthesized
# fallback so the shotguns and the sniper can lead without the limiter running out of room.
PLAY = {
    "lance": (2.0, 1.5),
    "breaker": (2.0, 1.0),
    "ravager": (1.5, 0.5),
    "vanta": (-1.0, -0.5),
    "hornet": (-2.0, -1.5),
    "mp40": (-3.2, -2.8),
    "sting": (-4.8, -4.2),
}

# Foley cut from the recordings: key -> list of (file, start s, end s). Times bracket one event.
# "@..." paths are CC0 reload recordings in assets-src/sounds/reload (see public/sounds/CREDITS.txt):
#   reload.wav           zer0_sol, "Handgun reload sound effect" (real handgun: release, mag in, slide)
#   assaultriflereload1_0.wav, gunreload1.wav   SpringySpringo, "Gun reload sounds" (airsoft rifle)
#   zer0_shotgun/...     zer0_sol, "Shotgun reload sound effects" (real shells into the tube)
#   equipment_clicks3.wav  LFA, "Equipment clicks III" (a real bolt-action rifle being cycled)
#   clipload1.wav        BMacZero, "Gun reload sound effects"
# Every reload part a weapon uses has a recording, so no synthesized metal "ting" plays in a reload
# (only the pouch rustle, `handle`, stays synthesized noise).
FOLEY = {
    # Pump stroke (Winchester Model 12): only for tube-fed guns (`shellReload`); no current weapon uses it.
    "pumpBack": [("Model 12/K_22P.wav", 4.235, 4.43)],
    "pumpFwd": [("Model 12/K_22P.wav", 4.69, 4.98)],
    "shellIn": [
        ("@zer0_shotgun/ShotgunSounds/4 Shell Reload.mp3", 1.12, 1.47),
        ("@zer0_shotgun/ShotgunSounds/4 Shell Reload.mp3", 2.18, 2.53),
        ("@zer0_shotgun/ShotgunSounds/4 Shell Reload.mp3", 3.235, 3.585),
    ],
    # Breaker DB-2 (double-barrel): lever click and barrels dropping, a real 12 ga shell seating in a chamber,
    # barrels snapping shut (equipment_clicks3 is a bolt rifle's metal; the shell takes are the zer0_sol shotgun pack).
    "breakOpen": [("@equipment_clicks3.wav", 3.255, 3.5)],
    "breakShut": [("@equipment_clicks3.wav", 3.72, 3.93)],
    "breaker.shellIn": [
        ("@zer0_shotgun/ShotgunSounds/Shell in Chamber.mp3", 0.49, 0.66),
        ("@zer0_shotgun/ShotgunSounds/Shell in Chamber.mp3", 0.685, 0.86),
        ("@zer0_shotgun/ShotgunSounds/First Shell.mp3", 0.34, 0.47),
    ],
    "magRelease": [("@gunreload1.wav", 0.045, 0.13)],
    "magOut": [("@assaultriflereload1_0.wav", 0.21, 0.5)],
    "magIn": [("@assaultriflereload1_0.wav", 1.0, 1.19)],
    "boltRelease": [("@assaultriflereload1_0.wav", 1.245, 1.5)],
    "chargeBack": [("@assaultriflereload1_0.wav", 1.17, 1.245)],
    "chargeFwd": [("@gunreload1.wav", 1.245, 1.52)],
    "sting.magOut": [("@reload.wav", 0.07, 0.3)],
    "sting.magIn": [("@reload.wav", 0.57, 0.86)],
    "sting.slideRelease": [("@reload.wav", 1.15, 1.48)],
    "lance.magIn": [("@clipload1.wav", 0.0, 0.26)],
    "boltUp": [("@equipment_clicks3.wav", 0.17, 0.34)],
    "boltBack": [("@equipment_clicks3.wav", 0.845, 1.05)],
    "boltFwd": [("@equipment_clicks3.wav", 1.44, 1.72)],
    "boltDown": [("@equipment_clicks3.wav", 2.15, 2.4)],
}
RELOAD_ROOT = os.path.join("assets-src", "sounds", "reload")


def resample_half(x):
    """96 kHz -> 48 kHz: windowed-sinc low-pass at 21 kHz, then decimate by 2."""
    n = 127
    k = np.arange(n) - (n - 1) / 2
    fc = 21000 / 96000
    h = 2 * fc * np.sinc(2 * fc * k) * np.blackman(n)
    h /= h.sum()
    out = np.stack([np.convolve(x[:, c], h, mode="same") for c in range(x.shape[1])], axis=1)
    return out[::2]


def resample(x, sr):
    """Band-limited FFT resample to SR (short clips only)."""
    n = int(round(len(x) * SR / sr))
    X = np.fft.rfft(x, axis=0)
    Y = np.zeros((n // 2 + 1, x.shape[1]), dtype=complex)
    k = min(len(X), len(Y))
    Y[:k] = X[:k]
    return np.fft.irfft(Y, n=n, axis=0) * (n / len(x))


def load(root, rel):
    path = os.path.join(RELOAD_ROOT, rel[1:]) if rel.startswith("@") else os.path.join(root, rel)
    x, sr = sf.read(path, always_2d=True, dtype="float64")
    if sr == 96000:
        x = resample_half(x)
    elif sr in (44100, 22050, 32000):
        x = resample(x, sr)
    elif sr != SR:
        raise SystemExit(f"unexpected sample rate {sr} in {rel}")
    return x


def onsets(x):
    """Sample index of each shot (peak above 30% of the file's peak, >0.4 s apart), at its first rise."""
    m = np.abs(x).max(axis=1)
    th = m.max() * 0.3
    hop = int(SR * 0.002)
    res, last = [], -10**9
    for i in range(0, len(m) - hop, hop):
        if m[i : i + hop].max() > th:
            if i - last > 0.4 * SR:
                # walk back to where the wave front starts (-30 dB below this peak)
                p = i + int(np.argmax(m[i : i + hop]))
                lim = m[p] * 0.03
                j = p
                while j > p - int(0.004 * SR) and m[j] > lim:
                    j -= 1
                res.append(j)
            last = i
    return res


def highpass(x, f):
    """2nd-order Butterworth high-pass (RBJ), per channel."""
    w = 2 * np.pi * f / SR
    cs, sn = np.cos(w), np.sin(w)
    al = sn / (2 * 0.7071)
    b = np.array([(1 + cs) / 2, -(1 + cs), (1 + cs) / 2])
    a = np.array([1 + al, -2 * cs, 1 - al])
    b, a = b / a[0], a / a[0]
    y = np.zeros_like(x)
    for c in range(x.shape[1]):
        x1 = x2 = y1 = y2 = 0.0
        xc, yc = x[:, c], y[:, c]
        for i in range(len(xc)):
            v = b[0] * xc[i] + b[1] * x1 + b[2] * x2 - a[1] * y1 - a[2] * y2
            x2, x1, y2, y1 = x1, xc[i], y1, v
            yc[i] = v
    return y


def fade(x, fin, hold, total):
    """Fade in over `fin` s; full level until `hold` s, then a smooth (raised-cosine^2) fade to zero at `total`."""
    n = len(x)
    t = np.arange(n) / SR
    g = np.ones(n)
    if fin > 0:
        g *= np.clip(t / fin, 0, 1)
    u = np.clip((t - hold) / max(1e-6, total - hold), 0, 1)
    g *= (0.5 + 0.5 * np.cos(np.pi * u)) ** 2
    return x * g[:, None]


LIMIT_DB = 12.0  # gain the clean limiter takes; anything above goes into the soft clipper (at most 5 dB)


def soft(x, drive):
    """
    Two stages, ceiling 0.97. A look-ahead peak limiter (1 ms look-ahead, 8 ms release) takes the first
    LIMIT_DB of gain by riding the level, so the crack keeps its shape and the body comes up under it;
    gain beyond that drives a tanh soft clipper, which adds density the way an overloaded close mic does.
    """
    lim = min(drive, 10 ** (LIMIT_DB / 20))
    y = x * lim
    m = np.abs(y).max(axis=1)
    la = int(0.001 * SR)
    pk = np.lib.stride_tricks.sliding_window_view(np.concatenate([m, np.zeros(la)]), la + 1).max(axis=1)[: len(m)]
    want = np.minimum(1.0, 0.9 / np.maximum(pk, 1e-9))
    g = np.empty_like(want)
    rel = np.exp(-1 / (0.008 * SR))
    cur = 1.0
    for i, w in enumerate(want):
        cur = w if w < cur else w + (cur - w) * rel
        g[i] = cur
    y = y * g[:, None] * (drive / lim)
    knee = 0.6
    a = np.abs(y)
    out = np.where(a <= knee, a, knee + (0.97 - knee) * np.tanh((a - knee) / (0.97 - knee)))
    return np.sign(y) * out


def rms(x):
    return float(np.sqrt(np.mean(np.square(x)) + 1e-20))


def loud50(x):
    """RMS (dBFS) of the mono sum over the first 50 ms after the onset."""
    m = x.mean(axis=1)
    i0 = int(np.argmax(np.abs(m) > 0.003 * np.abs(m).max()))
    return 20 * np.log10(rms(m[i0 : i0 + int(0.05 * SR)]))


def match(x, target_db):
    """
    Find the drive that brings the first 50 ms to `target_db`, capped at LIMIT_DB + 5 dB: beyond that
    the crack drowns in the body. AudioEngine's REC_GAIN trims what is left.
    """
    peak = np.abs(x).max()
    x = x * (0.97 / peak)
    lo, hi = 0.25, 10 ** ((LIMIT_DB + 5) / 20)
    for _ in range(18):
        mid = (lo * hi) ** 0.5
        if loud50(soft(x, mid)) < target_db:
            lo = mid
        else:
            hi = mid
    return soft(x, (lo * hi) ** 0.5), 20 * np.log10((lo * hi) ** 0.5)


def expander(x, floor_db=-42, ratio=3.0):
    """Downward expander (attack 1 ms, release 40 ms): pushes the hiss between foley transients down."""
    m = np.abs(x).max(axis=1)
    env = np.zeros_like(m)
    ga, gr = np.exp(-1 / (0.001 * SR)), np.exp(-1 / (0.04 * SR))
    e = 0.0
    for i, v in enumerate(m):
        e = ga * e + (1 - ga) * v if v > e else gr * e + (1 - gr) * v
        env[i] = e
    th = 10 ** (floor_db / 20)
    g = np.where(env >= th, 1.0, (np.maximum(env, 1e-9) / th) ** (ratio - 1))
    return x * g[:, None]


def write(out_dir, rel, x):
    path = os.path.join(out_dir, rel)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    x = np.clip(x, -1, 1).astype(np.float32)
    sf.write(path + ".ogg", x, SR, format="OGG", subtype="VORBIS", compression_level=0.62)
    sf.write(path + ".mp3", x, SR, format="MP3", subtype="MPEG_LAYER_III", compression_level=0.65, bitrate_mode="CONSTANT")
    return os.path.getsize(path + ".ogg"), os.path.getsize(path + ".mp3")


def onset_s(x):
    """Seconds to the first sample above 0.003 (the threshold AudioEngine.trimLead uses)."""
    return int(np.argmax(np.abs(x).max(axis=1) > 0.003)) / SR


def main():
    root, ref_dir, out_dir = sys.argv[1], sys.argv[2], sys.argv[3]
    refs = [f for f in os.listdir(ref_dir) if f.startswith("vanta-local") and f.endswith(".wav")]
    ref_db = float(np.mean([loud50(sf.read(os.path.join(ref_dir, f), always_2d=True)[0]) for f in refs]))
    print(f"Vanta reference: {ref_db:.1f} dBFS RMS over the first 50 ms")
    manifest = {"shots": {}, "foley": {}}
    tot_ogg = tot_mp3 = 0
    cache = {}

    def get(rel):
        if rel not in cache:
            cache[rel] = load(root, rel)
        return cache[rel]

    summary = {}
    for w, (local, remote) in SHOTS.items():
        keep_l, keep_r = SHAPE[w]
        entry = {"local": [], "remote": []}
        for role, takes, keep, target in (("local", local, keep_l, PLAY[w][0]), ("remote", remote, keep_r, PLAY[w][1])):
            levels, peaks = [], []
            for k, take in enumerate(takes):
                rel, idx = take[0], take[1]
                speed = take[2] if len(take) > 2 else 1.0
                x = get(rel)
                o = onsets(x)[idx]
                pre = int(0.0015 * SR)
                seg = x[o - pre : o + int((keep * speed + 0.05) * SR)].copy()
                if speed != 1.0:
                    seg = resample(seg, SR * speed)  # n = len / speed samples: pitch and tempo scale by `speed`
                seg = seg[: pre + int(keep * SR)]
                seg -= seg.mean(axis=0)
                seg = highpass(seg, 38)
                seg = fade(seg, 0.0012, keep * 0.35, keep)
                seg, drive = match(seg, ref_db + target)
                name = f"shots/{w}-{role}-{k + 1}"
                so, sm = write(out_dir, name, seg)
                tot_ogg += so
                tot_mp3 += sm
                entry[role].append({"f": name, "hit": 0})
                lvl = loud50(seg) - ref_db
                levels.append(lvl)
                peaks.append(np.abs(seg).max())
                mono = np.abs(seg).max(axis=1)
                lead = onset_s(seg) * 1000
                tpk = (int(np.argmax(mono)) / SR) * 1000 - lead
                print(f"  {name:26s} {rel} #{idx}{'' if speed == 1.0 else f' x{speed}'}  drive {drive:+.1f} dB  {lvl:+.1f} dB vs Vanta  lead {lead:.2f} ms  peak at +{tpk:.1f} ms")
            summary[(w, role)] = (target, float(np.mean(levels)), 20 * np.log10(max(peaks)))
        manifest["shots"][w] = entry

    print("\nPlayed level target vs achieved in the files (dB re Vanta, first 50 ms) and the REC_GAIN trim that closes the gap:")
    gains = {}
    for w in SHOTS:
        g = []
        for role in ("local", "remote"):
            t, a, pk = summary[(w, role)]
            gd = max(0.0, t - a)
            g.append(round(10 ** (gd / 20), 2))
            print(f"  {w:8s} {role:7s} target {t:+5.1f}  file {a:+5.1f}  peak {pk:+5.1f} dBFS  trim x{g[-1]:.2f} ({gd:+.1f} dB)")
        gains[w] = g
    print("  REC_GAIN = { " + ", ".join(f"{w}: [{a}, {b}]" for w, (a, b) in gains.items()) + " }")

    for key, cuts in FOLEY.items():
        lst = []
        for k, (rel, t0, t1) in enumerate(cuts):
            x = get(rel)
            seg = x[int(t0 * SR) : int(t1 * SR)].copy()
            seg -= seg.mean(axis=0)
            seg = highpass(seg, 110)
            seg = expander(seg / np.abs(seg).max(), -36)
            seg = fade(seg, 0.002, (t1 - t0) * 0.6, t1 - t0)
            seg *= 0.85 / np.abs(seg).max()
            mono = seg.mean(axis=1)
            hit = int(np.argmax(np.abs(mono))) / SR - onset_s(seg)
            name = f"foley/{key.replace('.', '-')}-{k + 1}"
            so, sm = write(out_dir, name, seg)
            tot_ogg += so
            tot_mp3 += sm
            lst.append({"f": name, "hit": round(hit, 4)})
            print(f"  {name:28s} {rel} {t0:.2f}-{t1:.2f}s  hit {hit * 1000:.0f} ms")
        manifest["foley"][key] = lst

    with open(os.path.join(out_dir, "manifest.json"), "w") as f:
        json.dump(manifest, f, indent=1)
    print(f"total: {tot_ogg / 1024:.0f} KB ogg, {tot_mp3 / 1024:.0f} KB mp3 (a browser fetches one set)")


if __name__ == "__main__":
    main()
