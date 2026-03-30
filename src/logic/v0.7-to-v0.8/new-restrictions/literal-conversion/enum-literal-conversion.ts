/**
 * enum-literal-conversion.ts
 * 
 * Solidity 0.8 New Restriction: explicit conversion from literals to enum types
 * 
 * Breaking Change (0.8.0):
 * - explicit conversion between a literal and an enum type is allowed only when the literal can represent a valid enum value
 * - before 0.8, out-of-range values such as MyEnum(5) were accepted, with ambiguous behavior
 * - from 0.8 onward, this becomes a compile error
 * 
 * Conversion algorithm (helper-function approach):
 * 1. Detection condition: the form MyEnum(L), where L is greater than or equal to the number of enum members
 * 2. Transformation:
 *    a. Generate one helper function per enum type in the contract:
 *       function _unsafeToMyEnum(uint256 v) internal pure returns (MyEnum e) {
 *           assembly { e := v }
 *       }
 *    b. Replace the original expression: MyEnum(L) → _unsafeToMyEnum(L)
 *    c. Check for naming collisions and append a suffix when necessary
 * 
 * Compared with the previous approach (temporary variable + assembly):
 * - Old: generate a temporary variable and assembly block for every conversion → risk of stack too deep
 * - New: generate one helper function per enum type → avoids stack too deep
 * 
 * Examples:
 * - Input:
 *   enum Status { Pending, Active, Closed }
 *   Status s = Status(5);  // out of range (only 0, 1, and 2 are valid)
 *   Status t = Status(10); // second occurrence of the same enum type
 * 
 * - Output:
 *   enum Status { Pending, Active, Closed }
 *   function _unsafeToStatus(uint256 v) internal pure returns (Status e) {
 *       assembly { e := v }
 *   }
 *   Status s = _unsafeToStatus(5);
 *   Status t = _unsafeToStatus(10);
 */

import {
    ASTNode,
    ASTContext,
    SourceUnit,
    FunctionCall,
    FunctionCallKind,
    Literal,
    Expression,
    EnumDefinition,
    Statement,
    ContractDefinition,
    FunctionDefinition,
    FunctionKind,
    FunctionVisibility,
    FunctionStateMutability,
    Identifier,
    InlineAssembly,
    Block,
    ParameterList,
    VariableDeclaration,
    DataLocation,
    StateVariableVisibility,
    Mutability,
    UserDefinedTypeName,
    ElementaryTypeName,
    ASTNodeFactory,
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

/**
 * Information about a conversion target.
 */
interface EnumConversionInfo {
    funcCall: FunctionCall;       // Original MyEnum(L) node
    enumDef: EnumDefinition;      // Enum definition
    literalValue: string;         // Literal value
    contract: ContractDefinition; // Containing contract
}

/**
 * Result of helper-function naming collision checks.
 */
interface HelperFunctionInfo {
    enumDef: EnumDefinition;
    helperName: string;           // Collision-free function name
    helperFuncId: number;         // ID of the generated FunctionDefinition
}

/**
 * Upgrader that converts MyEnum(LITERAL) into helper-function calls.
 * 
 * Old approach: temporary variable + assembly → risk of stack too deep
 * New approach: generate one helper function per enum type → avoids stack too deep
 */
export class EnumLiteralConversionUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'enumLiteralConversion';
    readonly description = 'Convert out-of-range enum literal conversions to helper function calls for 0.7→0.8 compatibility';

    private context!: ASTContext;

    /**
     * Process SourceUnit nodes only.
     */
    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit || node.constructor.name === 'SourceUnit';
    }

    /**
     * Get the node type, including compatibility with mocks.
     */
    private getNodeType(node: ASTNode): string {
        return (node as any).type || node.constructor.name;
    }

    /**
     * Find an enum definition by name.
     */
    private findEnumDefinition(sourceUnit: SourceUnit, enumName: string): EnumDefinition | null {
        for (const child of sourceUnit.getChildrenByType(EnumDefinition)) {
            if (child.name === enumName) {
                return child;
            }
        }

        // Also search for enums defined inside contracts.
        for (const contract of sourceUnit.getChildrenByType(ContractDefinition)) {
            for (const enumDef of contract.getChildrenByType(EnumDefinition)) {
                if (enumDef.name === enumName) {
                    return enumDef;
                }
            }
        }

        return null;
    }

    /**
     * Check whether a FunctionCall is an enum conversion.
     */
    private isEnumConversion(funcCall: FunctionCall, sourceUnit: SourceUnit): { enumDef: EnumDefinition; literalValue: string } | null {
        const expr = funcCall.vExpression;
        const exprType = this.getNodeType(expr);

        // Case where the expression is an Identifier (user-defined type).
        if (exprType === 'Identifier') {
            const identifier = expr as Identifier;
            const enumName = identifier.name;
            const enumDef = this.findEnumDefinition(sourceUnit, enumName);

            if (!enumDef) return null;

            // Ensure there is a single literal argument.
            if (funcCall.vArguments.length !== 1) return null;

            const arg = funcCall.vArguments[0];
            const argType = this.getNodeType(arg);

            if (argType !== 'Literal') return null;

            const literal = arg as Literal;
            if (literal.kind !== 'number') return null;

            return { enumDef, literalValue: literal.value };
        }

        return null;
    }

    /**
     * Check whether the literal value is out of range for the enum.
     */
    private isOutOfRange(literalValue: string, enumDef: EnumDefinition): boolean {
        try {
            const value = BigInt(literalValue);
            const memberCount = BigInt(enumDef.vMembers.length);

            return value >= memberCount || value < 0n;
        } catch {
            return false;
        }
    }

    /**
     * Find the contract that contains the node.
     */
    private findContainingContract(node: ASTNode): ContractDefinition | null {
        let current: ASTNode | undefined = node;
        while (current) {
            const nodeType = this.getNodeType(current);
            if (nodeType === 'ContractDefinition' || current instanceof ContractDefinition) {
                return current as ContractDefinition;
            }
            current = current.parent;
        }
        return null;
    }

    /**
     * Collect existing function names in the contract.
     */
    private collectExistingFunctionNames(contract: ContractDefinition): Set<string> {
        const names = new Set<string>();
        try {
            const funcs = contract.getChildrenByType(FunctionDefinition);
            for (const func of funcs) {
                if (func.name) {
                    names.add(func.name);
                }
            }
        } catch {
            // In mock environments, getChildrenByType may be incomplete.
        }
        return names;
    }

    /**
     * Generate a helper function name, including collision checks.
     * 
     * Base name: _unsafeTo{EnumName}
     * On collision: _unsafeTo{EnumName}_2, _unsafeTo{EnumName}_3, ...
     */
    private generateHelperName(enumName: string, existingNames: Set<string>): string {
        const baseName = `_unsafeTo${enumName}`;
        
        if (!existingNames.has(baseName)) {
            return baseName;
        }

        // Add a suffix when there is a collision.
        let suffix = 2;
        while (existingNames.has(`${baseName}_${suffix}`)) {
            suffix++;
        }

        const resolvedName = `${baseName}_${suffix}`;
        console.log(`[EnumLiteralConversion] Naming collision detected: ${baseName} → ${resolvedName}`);
        return resolvedName;
    }

    /**
     * Get the next node ID.
     */
    private nextId(): number {
        return ++(this.context as any).lastId;
    }

    /**
     * Create the AST node for the helper function.
     * 
     * Generated code:
     * function _unsafeToEnumName(uint256 v) internal pure returns (EnumName e) {
     *     assembly { e := v }
     * }
     */
    private createHelperFunction(
        enumDef: EnumDefinition,
        helperName: string,
        contractId: number
    ): FunctionDefinition {
        const enumName = enumDef.name;

        // --- Parameter: uint256 v ---
        const paramTypeName = new ElementaryTypeName(
            this.nextId(), '0:0:0', 'uint256', 't_uint256', 'uint256'
        );
        this.context.register(paramTypeName);

        const paramVar = new VariableDeclaration(
            this.nextId(), '0:0:0',
            false,           // constant
            false,           // indexed
            'v',             // name
            contractId,      // scope
            false,           // stateVariable
            DataLocation.Default, // storageLocation
            StateVariableVisibility.Default, // visibility
            Mutability.Mutable,   // mutability
            'uint256',       // typeString
            't_uint256',     // typeIdentifier
            undefined,       // documentation
            paramTypeName    // typeName
        );
        this.context.register(paramVar);

        const paramList = new ParameterList(
            this.nextId(), '0:0:0', [paramVar]
        );
        this.context.register(paramList);

        // --- Return value: EnumName e ---
        const retTypeName = new UserDefinedTypeName(
            this.nextId(), '0:0:0',
            `enum ${enumName}`, // typeString
            undefined,       // typeIdentifier
            enumName,        // name
            enumDef.id       // referencedDeclaration
        );
        this.context.register(retTypeName);

        const retVar = new VariableDeclaration(
            this.nextId(), '0:0:0',
            false,           // constant
            false,           // indexed
            'e',             // name
            contractId,      // scope
            false,           // stateVariable
            DataLocation.Default,
            StateVariableVisibility.Default,
            Mutability.Mutable,
            `enum ${enumName}`,
            undefined,
            undefined,       // documentation
            retTypeName      // typeName
        );
        this.context.register(retVar);

        const retList = new ParameterList(
            this.nextId(), '0:0:0', [retVar]
        );
        this.context.register(retList);

        // --- assembly { e := v } ---
        const yulBlock = {
            nodeType: 'YulBlock',
            src: '0:0:0',
            statements: [{
                nodeType: 'YulAssignment',
                src: '0:0:0',
                variableNames: [{
                    nodeType: 'YulIdentifier',
                    name: 'e',
                    src: '0:0:0'
                }],
                value: {
                    nodeType: 'YulIdentifier',
                    name: 'v',
                    src: '0:0:0'
                }
            }]
        };

        const assemblyStmt = new InlineAssembly(
            this.nextId(), '0:0:0',
            [],              // externalReferences
            undefined,       // operations
            yulBlock         // yul
        );
        this.context.register(assemblyStmt);

        // --- Block { assembly { e := v } } ---
        const body = new Block(
            this.nextId(), '0:0:0',
            [assemblyStmt]
        );
        this.context.register(body);

        // --- function _unsafeToEnumName(uint256 v) internal pure returns (EnumName e) { ... } ---
        const funcDef = new FunctionDefinition(
            this.nextId(), '0:0:0',
            contractId,                        // scope
            FunctionKind.Function,             // kind
            helperName,                        // name
            false,                             // virtual
            FunctionVisibility.Internal,       // visibility
            FunctionStateMutability.Pure,      // stateMutability
            false,                             // isConstructor
            paramList,                         // parameters
            retList,                           // returnParameters
            [],                                // modifiers
            undefined,                         // overrideSpecifier
            body                               // body
        );
        this.context.register(funcDef);

        return funcDef;
    }

    /**
     * Rewrite the FunctionCall node into a helper-function call.
     * MyEnum(5) → _unsafeToMyEnum(5)
     */
    private rewriteFunctionCall(
        funcCall: FunctionCall,
        helperName: string,
        helperFuncId: number,
        enumName: string
    ): void {
        // Create a new Identifier that refers to the helper function.
        const newIdentifier = new Identifier(
            this.nextId(), funcCall.src,
            `function (uint256) pure returns (enum ${enumName})`, // typeString
            undefined,
            helperName,     // name
            helperFuncId    // referencedDeclaration
        );
        this.context.register(newIdentifier);

        // Replace vExpression with the new Identifier.
        const oldExpr = funcCall.vExpression;
        (funcCall as any).vExpression = newIdentifier;
        newIdentifier.parent = funcCall;

        // Change kind from TypeConversion to FunctionCall.
        (funcCall as any).kind = FunctionCallKind.FunctionCall;
    }

    /**
     * Collect conversion targets.
     */
    private collectConversions(sourceUnit: SourceUnit): EnumConversionInfo[] {
        const conversions: EnumConversionInfo[] = [];

        for (const funcCall of sourceUnit.getChildrenByType(FunctionCall, true)) {
            const conversionInfo = this.isEnumConversion(funcCall, sourceUnit);
            if (!conversionInfo) continue;

            const { enumDef, literalValue } = conversionInfo;

            // Range check.
            if (!this.isOutOfRange(literalValue, enumDef)) continue;

            // Find the containing contract.
            const contract = this.findContainingContract(funcCall);
            if (!contract) continue;

            conversions.push({
                funcCall,
                enumDef,
                literalValue,
                contract
            });
        }

        return conversions;
    }

    /**
     * Main process.
     */
    process(node: SourceUnit, context: ASTContext): void {
        this.context = context;

        // Collect conversion targets.
        const conversions = this.collectConversions(node);

        if (conversions.length === 0) {
            console.log('[EnumLiteralConversion] No out-of-range enum literal conversions found');
            return;
        }

        console.log(`[EnumLiteralConversion] Found ${conversions.length} out-of-range enum literal conversion(s)`);

        // Group by contract and enum type.
        // key: `${contractId}:${enumName}`
        const groupedByContractEnum = new Map<string, {
            contract: ContractDefinition;
            enumDef: EnumDefinition;
            funcCalls: FunctionCall[];
        }>();

        for (const conv of conversions) {
            const key = `${conv.contract.id}:${conv.enumDef.name}`;
            const existing = groupedByContractEnum.get(key);
            if (existing) {
                existing.funcCalls.push(conv.funcCall);
            } else {
                groupedByContractEnum.set(key, {
                    contract: conv.contract,
                    enumDef: conv.enumDef,
                    funcCalls: [conv.funcCall]
                });
            }
        }

        // Generate helper functions for each group.
        let totalConverted = 0;

        for (const [key, group] of groupedByContractEnum) {
            const { contract, enumDef, funcCalls } = group;

            // Collect existing function names and check for collisions.
            const existingNames = this.collectExistingFunctionNames(contract);

            // Generate the helper function name with collision avoidance.
            const helperName = this.generateHelperName(enumDef.name, existingNames);

            // Create the helper function AST node.
            const helperFunc = this.createHelperFunction(enumDef, helperName, contract.id);

            // Add the helper function to the contract.
            try {
                contract.appendChild(helperFunc);
            } catch {
                // appendChild may be unavailable in mock environments.
                // In that case, record the information only.
                (contract as any).__enumHelperFunctions = (contract as any).__enumHelperFunctions || [];
                (contract as any).__enumHelperFunctions.push({
                    name: helperName,
                    enumName: enumDef.name,
                    funcId: helperFunc.id
                });
            }

            // Rewrite each FunctionCall into a helper-function call.
            for (const funcCall of funcCalls) {
                this.rewriteFunctionCall(funcCall, helperName, helperFunc.id, enumDef.name);
                totalConverted++;
            }

            console.log(`[EnumLiteralConversion] ${contract.name}.${enumDef.name}: helper function '${helperName}' created, ${funcCalls.length} call(s) rewritten`);

            // Add it to the existing-name set to avoid collisions with other enums in the same contract.
            existingNames.add(helperName);
        }

        console.log(`[EnumLiteralConversion] Transformed ${totalConverted} conversion(s) using ${groupedByContractEnum.size} helper function(s)`);
    }
}
