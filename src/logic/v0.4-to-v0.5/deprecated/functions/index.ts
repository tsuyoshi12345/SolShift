/**
 * Deprecated function-related features
 *
 * Functions disallowed in Solidity 0.5.
 */

// callcode removed (callcode → delegatecall)
export { CallcodeToDelegatecallUpgrader } from './callcode-to-delegatecall';

// suicide removed (suicide → selfdestruct)
export { SuicideToSelfdestructUpgrader } from './suicide-to-selfdestruct';

// sha3 removed (sha3 → keccak256)
export { Sha3ToKeccakUpgrader } from './sha3-to-keccak';

// throw removed (throw → assert(false) / revert())
export { ThrowToAssertUpgrader } from './throw-to-assert';

// block.blockhash removed (block.blockhash() → blockhash())
export { BlockBlockhashUpgrader } from './block-blockhash';
