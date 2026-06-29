# Dark Mode Implementation Plan

## Overview
Implement support for system-driven dark mode within the Dunbar app. This involves expanding our theme definitions to include a dark palette and ensuring all components adapt correctly based on the user's device settings.

## Proposed Steps

### 1. Refactor Theme Constants (`src/constants/theme.ts`)
- Define `LightPalette` and `DarkPalette` objects containing the full range of colors (bg, surface, ink, etc.).
- Replace the single `Colors` object with a consistent mapping that selects between these palettes based on system settings.

### 2. Component Migration & Audit
- Identify all components currently consuming the legacy `Colors` constant (e.g., `Text`, `Card`, `Button`, `Pill`).
- Update internal component code to use the theme-aware selection method, ensuring consistent colors across both modes.
- Verify that specific elements like high-contrast "accent" buttons and "sage" status indicators are clearly visible in both light and dark contexts.

### 3. Style Verification
- Go through key screens (e.g., `today`, `settings`, `search`) to ensure that colors, borders (`borderStrong`), and gradients align with the new theme definitions.
- Ensure labels like "faint" and "faintest" have sufficient contrast against both background types.

### 4. Testing & Validation
- Validate system switch behavior using an emulator or physical device during development.
- Verify that no hardcoded hex values remain in user-facing components.