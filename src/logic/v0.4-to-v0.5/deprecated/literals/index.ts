/**
 * Deprecated literal and suffix-related features
 *
 * Literal syntax disallowed in Solidity 0.5.
 */

// 0X → 0x (uppercase prefix disallowed)
export { HexPrefixUpgrader } from './hex-prefix';

// Hex literal with unit denomination disallowed
export { HexLiteralUnitUpgrader } from './hex-literal-unit';

// Trailing dots without a following digit disallowed (10. → 10.0)
export { TrailingDotUpgrader } from './trailing-dot';

// years unit disallowed (2 years → 730 days)
export { YearsUnitUpgrader } from './years-unit';
