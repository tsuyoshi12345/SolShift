/**
 * CallToStaticcallUpgrader
 *
 * Starting from the Byzantium EVM version, view and pure functions are called
 * with the STATICCALL opcode. This prevents state changes at the EVM level.
 *
 * Original breaking change:
 *   If the EVM version is Byzantium or later, Pure and View functions are
 *   called using STATICCALL instead of CALL. As a result, state changes are no
 *   longer possible at the EVM level.
 *
 * This upgrader rewrites .call() into .staticcall() for read-only functions.
 *
 * Detection rules:
 * 1. Functions explicitly marked view/pure in interface definitions
 * 2. Function name heuristics (get*, balanceOf, totalSupply, name, symbol, decimals, etc.)
 * 3. Known read-only functions from standard interfaces such as ERC20 and ERC721
 *
 * Example conversion:
 *   addr.call(abi.encodeWithSignature("balanceOf(address)", account))
 *   -> addr.staticcall(abi.encodeWithSignature("balanceOf(address)", account))
 */

import {
    ASTContext,
    ASTNode,
    SourceUnit,
    ContractDefinition,
    FunctionDefinition,
    FunctionCall,
    MemberAccess,
    Identifier,
    Literal,
    FunctionCallKind,
    Expression,
    StateVariableVisibility,
    FunctionStateMutability
} from 'solc-typed-ast';

import { BaseASTUpgrader } from '../../base';

/**
 * Patterns commonly associated with read-only functions.
 */
const VIEW_FUNCTION_PATTERNS: RegExp[] = [
    /^get[A-Z_]/,           // starts with get (getBalance, get_value, etc.)
    /^is[A-Z_]/,            // starts with is (isOwner, is_valid, etc.)
    /^has[A-Z_]/,           // starts with has (hasRole, etc.)
    /^can[A-Z_]/,           // starts with can (canTransfer, etc.)
    /^check[A-Z_]/,         // starts with check
    /^verify[A-Z_]/,        // starts with verify
    /^calculate[A-Z_]/,     // starts with calculate
    /^compute[A-Z_]/,       // starts with compute
    /^estimate[A-Z_]/,      // starts with estimate
    /^query[A-Z_]/,         // starts with query
    /^fetch[A-Z_]/,         // starts with fetch
    /^read[A-Z_]/,          // starts with read
    /^lookup[A-Z_]/,        // starts with lookup
    /^find[A-Z_]/,          // starts with find
    /^search[A-Z_]/,        // starts with search
    /^count[A-Z_]/,         // starts with count
    /^length$/i,            // length
    /^size$/i,              // size
    /^exists$/i,            // exists
];

/**
 * Known read-only function names (exact match).
 */
const KNOWN_VIEW_FUNCTIONS: Set<string> = new Set([
    // ERC20
    'name',
    'symbol',
    'decimals',
    'totalSupply',
    'balanceOf',
    'allowance',
    
    // ERC721
    'ownerOf',
    'tokenURI',
    'baseURI',
    'getApproved',
    'isApprovedForAll',
    'tokenOfOwnerByIndex',
    'tokenByIndex',
    'supportsInterface',
    
    // ERC1155
    'uri',
    'balanceOfBatch',
    
    // ERC165
    'supportsInterface',
    
    // Ownable
    'owner',
    'isOwner',
    
    // AccessControl
    'hasRole',
    'getRoleAdmin',
    'getRoleMember',
    'getRoleMemberCount',
    
    // Common read-only functions
    'version',
    'VERSION',
    'getVersion',
    'getOwner',
    'getBalance',
    'getAddress',
    'getCount',
    'getLength',
    'getSize',
    'getIndex',
    'getInfo',
    'getDetails',
    'getStatus',
    'getState',
    'getData',
    'getValue',
    'getPrice',
    'getRate',
    'getAmount',
    'getTotal',
    'getTime',
    'getTimestamp',
    'getBlock',
    'getHash',
    'getNonce',
    'getId',
    'getName',
    'getSymbol',
    'getDecimals',
]);

/**
 * Function name patterns that likely mutate state.
 */
const MUTATING_FUNCTION_PATTERNS: RegExp[] = [
    /^set[A-Z_]/,           // starts with set
    /^update[A-Z_]/,        // starts with update
    /^add[A-Z_]/,           // starts with add
    /^remove[A-Z_]/,        // starts with remove
    /^delete[A-Z_]/,        // starts with delete
    /^create[A-Z_]/,        // starts with create
    /^destroy[A-Z_]/,       // starts with destroy
    /^mint[A-Z_]?/i,        // mint
    /^burn[A-Z_]?/i,        // burn
    /^transfer[A-Z_]?/i,    // transfer
    /^approve[A-Z_]?/i,     // approve
    /^send[A-Z_]?/i,        // send
    /^withdraw[A-Z_]?/i,    // withdraw
    /^deposit[A-Z_]?/i,     // deposit
    /^swap[A-Z_]?/i,        // swap
    /^execute[A-Z_]?/i,     // execute
    /^submit[A-Z_]?/i,      // submit
    /^cancel[A-Z_]?/i,      // cancel
    /^pause[A-Z_]?/i,       // pause
    /^unpause[A-Z_]?/i,     // unpause
    /^lock[A-Z_]?/i,        // lock
    /^unlock[A-Z_]?/i,      // unlock
    /^claim[A-Z_]?/i,       // claim
    /^stake[A-Z_]?/i,       // stake
    /^unstake[A-Z_]?/i,     // unstake
    /^initialize[A-Z_]?/i,  // initialize
    /^init[A-Z_]?/i,        // init
    /^renounce[A-Z_]?/i,    // renounce
    /^revoke[A-Z_]?/i,      // revoke
    /^grant[A-Z_]?/i,       // grant
];

/**
 * Known mutating function names (exact match)
 */
const KNOWN_MUTATING_FUNCTIONS: Set<string> = new Set([
    // ERC20
    'transfer',
    'transferFrom',
    'approve',
    'increaseAllowance',
    'decreaseAllowance',
    
    // ERC721
    'safeTransferFrom',
    'setApprovalForAll',
    
    // ERC1155
    'safeBatchTransferFrom',
    
    // Common mutating functions
    'mint',
    'burn',
    'send',
    'withdraw',
    'deposit',
    'swap',
    'execute',
    'submit',
    'cancel',
    'pause',
    'unpause',
    'lock',
    'unlock',
    'claim',
    'stake',
    'unstake',
    'initialize',
    'renounceOwnership',
    'transferOwnership',
]);

export class CallToStaticcallUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'CallToStaticcallUpgrader';
    readonly description = 'Rewrite .call() to .staticcall() for view/pure functions';

    private context: ASTContext | null = null;
    private nextId: number = 0;
    
    /** Signatures of view/pure functions defined in interfaces or contracts. */
    private knownViewFunctions: Map<string, Set<string>> = new Map();

    /**
     * Support SourceUnit only.
     */
    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit;
    }

    /**
     * Run the transformation.
     */
    process(sourceUnit: SourceUnit, context: ASTContext): void {
        this.context = context;
        this.nextId = context.lastId ?? 0;
        this.knownViewFunctions.clear();
        
        // Collect view/pure functions from interfaces and contract definitions.
        this.collectViewFunctionsFromDefinitions(sourceUnit);
        
        // Find .call() uses and rewrite them when appropriate.
        this.processNode(sourceUnit);
    }

    /**
     * Collect view/pure functions from interface and contract definitions.
     */
    private collectViewFunctionsFromDefinitions(sourceUnit: SourceUnit): void {
        for (const node of sourceUnit.getChildrenByType(ContractDefinition)) {
            const contractName = node.name;
            const viewFunctions = new Set<string>();
            
            for (const func of node.vFunctions) {
                if (func.stateMutability === FunctionStateMutability.View ||
                    func.stateMutability === FunctionStateMutability.Pure) {
                    // Build the function signature.
                    const paramTypes = func.vParameters.vParameters
                        .map(p => this.getParameterTypeString(p.typeString))
                        .join(',');
                    const signature = `${func.name}(${paramTypes})`;
                    viewFunctions.add(signature);
                    viewFunctions.add(func.name); // Also register the bare function name.
                }
            }
            
            if (viewFunctions.size > 0) {
                this.knownViewFunctions.set(contractName, viewFunctions);
            }
        }
    }

    /**
     * Normalize a parameter type string.
     */
    private getParameterTypeString(typeString: string): string {
        // Leave primitive types like "uint256" and "address" unchanged.
        // Convert "contract MyContract" into "address".
        if (typeString.startsWith('contract ')) {
            return 'address';
        }
        // Keep "struct MyStruct" as-is for simplicity.
        return typeString.split(' ').pop() || typeString;
    }

    /**
     * Process nodes recursively.
     */
    private processNode(node: ASTNode): void {
        // Check FunctionCall nodes.
        if (node instanceof FunctionCall) {
            this.checkAndTransformCall(node);
        }

        // Process child nodes recursively.
        for (const child of node.children) {
            this.processNode(child);
        }
    }

    /**
      * Check whether .call() should be rewritten to .staticcall() and do so if needed.
     */
    private checkAndTransformCall(call: FunctionCall): void {
          // Check that this is a MemberAccess calling .call.
        if (!(call.vExpression instanceof MemberAccess)) return;
        
        const memberAccess = call.vExpression;
        if (memberAccess.memberName !== 'call') return;
        
        // Inspect the arguments and extract the target function information.
        const functionInfo = this.extractFunctionInfo(call);
        if (!functionInfo) return;
        
        const { functionName, signature } = functionInfo;
        
        // Determine whether the target function is view/pure.
        if (!this.isViewOrPureFunction(functionName, signature)) {
            return;
        }
        
        // Rewrite .call to .staticcall.
        this.transformToStaticcall(call, memberAccess);
    }

    /**
     * Extract function information from the call.
     */
    private extractFunctionInfo(call: FunctionCall): { functionName: string; signature: string | null } | null {
        const args = call.vArguments;
        if (args.length === 0) return null;
        
        const firstArg = args[0];
        
        // Pattern 1: abi.encodeWithSignature("functionName(types)", ...)
        if (firstArg instanceof FunctionCall && firstArg.vExpression instanceof MemberAccess) {
            const ma = firstArg.vExpression;
            if (ma.memberName === 'encodeWithSignature' && firstArg.vArguments.length > 0) {
                const sigArg = firstArg.vArguments[0];
                if (sigArg instanceof Literal && sigArg.kind === 'string') {
                    const signature = sigArg.value;
                    const functionName = this.extractFunctionNameFromSignature(signature);
                    return { functionName, signature };
                }
            }
            // Pattern 2: abi.encodeWithSelector(selector, ...)
            if (ma.memberName === 'encodeWithSelector') {
                // The function name cannot be recovered from a selector alone.
                return null;
            }
            // Pattern 3: abi.encode(...) - function name is unknown.
            if (ma.memberName === 'encode' || ma.memberName === 'encodePacked') {
                return null;
            }
        }
        
        // Pattern 4: string literal holding a function signature.
        if (firstArg instanceof Literal && firstArg.kind === 'string') {
            const value = firstArg.value;
            if (this.isFunctionSignature(value)) {
                const functionName = this.extractFunctionNameFromSignature(value);
                return { functionName, signature: value };
            }
        }
        
        return null;
    }

    /**
    * Extract the function name from a signature string.
     */
    private extractFunctionNameFromSignature(signature: string): string {
        const match = signature.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\(/);
        return match ? match[1] : '';
    }

    /**
    * Check whether the string is a function signature.
     */
    private isFunctionSignature(value: string): boolean {
        return /^[a-zA-Z_][a-zA-Z0-9_]*\([^)]*\)$/.test(value);
    }

    /**
    * Determine whether the target function is view/pure.
     */
    private isViewOrPureFunction(functionName: string, signature: string | null): boolean {
        if (!functionName) return false;
        
        // 1. If it is clearly a mutating function, return false.
        if (this.isMutatingFunction(functionName)) {
            return false;
        }
        
        // 2. Return true for known read-only function names.
        if (KNOWN_VIEW_FUNCTIONS.has(functionName)) {
            return true;
        }
        
        // 3. Return true if defined as view/pure in an interface or contract.
        for (const [, viewFunctions] of this.knownViewFunctions) {
            if (viewFunctions.has(functionName)) {
                return true;
            }
            if (signature && viewFunctions.has(signature)) {
                return true;
            }
        }
        
        // 4. Fall back to function name heuristics.
        for (const pattern of VIEW_FUNCTION_PATTERNS) {
            if (pattern.test(functionName)) {
                return true;
            }
        }
        
        // If uncertain, keep .call() as the conservative choice.
        return false;
    }

    /**
     * Determine whether the function is mutating.
     */
    private isMutatingFunction(functionName: string): boolean {
        // Known mutating functions.
        if (KNOWN_MUTATING_FUNCTIONS.has(functionName)) {
            return true;
        }
        
        // Pattern-based matching.
        for (const pattern of MUTATING_FUNCTION_PATTERNS) {
            if (pattern.test(functionName)) {
                return true;
            }
        }
        
        return false;
    }

    /**
     * Rewrite .call to .staticcall.
     */
    private transformToStaticcall(call: FunctionCall, memberAccess: MemberAccess): void {
        const originalMemberName = memberAccess.memberName;
        
        // Change memberName to staticcall.
        (memberAccess as any).memberName = 'staticcall';
        
        // Update the typeString as well.
        if (memberAccess.typeString) {
            const newTypeString = memberAccess.typeString.replace(/\.call\b/, '.staticcall');
            (memberAccess as any).typeString = newTypeString;
        }
    }

    /**
    * Get the next ID.
     */
    private getNextId(): number {
        return ++this.nextId;
    }
}
