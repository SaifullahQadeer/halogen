# DEADSHOT settings (reference for the settings rewrite)

Read from the live deadshot.io settings screen on 2026-12-04. Values are the ones shown
(defaults, except where that browser had already changed them).

Layout: left sidebar (General, Controls, Keybinds, Audio, Video, Crosshair, Controller) that
jumps within ONE scrolling list; small grey uppercase section titles; each row = label left,
control right (toggle, slider + number box, dropdown, key button + red ✕ to clear). The
crosshair preview (grid background) stays pinned while its rows scroll. Styling: halogen/css/settings.css.

## General
| Setting | Control | Value |
|---|---|---|
| Region | dropdown | North America / South India … |
| Language | dropdown | Default |
| Show FPS / Ping | toggle | off |
| Left-Handed | toggle | off |

## Controls
| Setting | Control | Value |
|---|---|---|
| Raw Mouse Input | toggle | on |
| Inverse Mouse Y | toggle | off |
| Sensitivity | slider + box | 1.500 |
| Zoom Sens Multiplier | slider + box | 0.70 |
| Toggle ADS | toggle | off |

## Keybinds
Forward W · Backward S · Left A · Right D · Slide Shift · Crouch Ctrl · ADS (shown "L") ·
Shoot (shown "K") · Jump Space · Reload R · Leaderboard Tab · Inspect F · Switch Weapon Q ·
Weapon Slot 1 = 1 · Weapon Slot 2 = 2 · Party Chat P · Quick Chat Z · Buy Menu B · Use E ·
Smoke 4 · Flash 5 · Molotov 6 · Bomb V · Drop Weapon G · Knife 3 · Spray T

## Audio
Master Volume 60 · Sound Effects 100 · Ambient Noise 100 (sliders + boxes, 0-100)

## Video
| Setting | Control | Value |
|---|---|---|
| Anti-Aliasing | toggle | off |
| Low Latency Rendering | toggle | off |
| Fullscreen | toggle | on |
| Field of View | slider + box | 90 |
| Resolution | slider + box | 1.00 |
| FP Bullet Tracers | toggle | on |
| Enemy Outline | dropdown | Red |
| Sight Color | dropdown | Red |

## Crosshair
Preview on a grid. Behavior: Static Crosshair (off), Center Dot (on). Color: Color (#EEEEEE,
picker), Alpha 178 (0-255). Shape: Thickness 3, Length 15, Spacing 0.25. Outline: Outline
Thickness 1, Outline Alpha 178.

## Controller
- Device: Active Controller (status text), Enable Gamepad (on), Button Icons (Auto), Confirm
  Button (Auto), Button Layout (Default Layout), Stick Layout (Default), Touch Controls with
  Controller (Auto)
- Look: Horizontal Sensitivity 1.00, Vertical Sensitivity 1.00, ADS Multiplier 0.70, Scope
  Multiplier 2.00, Aim Assist Strength 1.00, Look Acceleration (off), Invert Look X (off),
  Invert Look Y (off), Response Curve (Exponential)
- Deadzones: Move Inner 0.10, Move Outer 0.00, Look Inner 0.10, Look Outer 0.00, Trigger
  Activation 0.50, Invert Move X (off), Invert Move Y (off)
- Vibration: Vibration (on), Vibration Strength 0.70, Test Vibration (button)
- Bindings: Jump South · Slide East · Crouch R3 · Reload West · ADS L2 · Shoot R2 · Inspect
  (hold) · Pause Menu · Scoreboard View · Chat Unbound · Switch Weapon North · Knife R1 ·
  Utility L1 · Bomb D-pad Down · Use (hold) · Buy Menu D-pad Right · Drop Weapon (hold) ·
  Spray D-pad Up · Quick Chat D-pad Left
- Reset: Reset Bindings · Reset Tuning · Reset All
