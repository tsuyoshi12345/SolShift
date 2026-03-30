/**
 * MappingStructAssignmentUpgrader
 * 
 * v0.6 -> v0.7: expand assignments for structs that contain mappings
 * 
 * Starting with Solidity 0.7.0, assignments to structs or arrays that contain
 * mappings became compile-time errors. Previously, mapping fields were skipped
 * implicitly, which was easy to misunderstand.
 * 
 * Conversion algorithm:
 * 1. Find Assignment nodes
 * 2. Check whether the involved types contain mappings
 * 3. If they do, expand the assignment member by member:
 *    - primitive fields: direct assignment (lhs.member = rhs.member)
 *    - mapping fields: skip
 *    - struct fields: expand recursively
 *    - array fields: expand with a for loop
 * 4. Replace the original assignment with the expanded statements
 * 
 * Example:
 *   // Before
 *   users[id] = newUser;  // User contains a mapping
 *   
 *   // After
 *   users[id].name = newUser.name;
 *   users[id].balance = newUser.balance;
 *   // users[id].allowances is skipped because it is a mapping
 */

import {
    ASTContext,
    ASTNode,
    SourceUnit,
    ContractDefinition,
    StructDefinition,
    VariableDeclaration,
    FunctionDefinition,
    Assignment,
    Mapping,
    ArrayTypeName,
    UserDefinedTypeName,
    ExpressionStatement,
    MemberAccess,
    Identifier,
    IndexAccess,
    ForStatement,
    Block,
    FunctionCall,
    FunctionCallKind,
    FunctionKind,
    FunctionVisibility,
    FunctionStateMutability,
    ParameterList,
    Literal,
    LiteralKind,
    Expression,
    VariableDeclarationStatement
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

/**
 * Information about an expanded assignment.
 */
export interface ExpandedAssignment {
    /** Left-hand expression as a string. */
    lhs: string;
    /** Right-hand expression as a string. */
    rhs: string;
    /** Member name. */
    memberName: string;
    /** Type name. */
    typeName: string;
    /** Whether this member was skipped, e.g. for mappings. */
    skipped: boolean;
    /** Nesting depth. */
    depth: number;
}

/**
 * Type information for a struct member.
 */
export interface MemberTypeInfo {
    name: string;
    typeName: string;
    isMapping: boolean;
    isStruct: boolean;
    isArray: boolean;
    /** Struct definition name, for struct members. */
    structName?: string;
    /** Element type information, for array members. */
    elementType?: MemberTypeInfo;
}

/**
 * Result of assignment expansion.
 */
export interface AssignmentExpansionResult {
    /** Expanded assignment entries. */
    assignments: ExpandedAssignment[];
    /** Generated code. */
    code: string;
    /** Whether a for loop is required. */
    needsForLoop: boolean;
    /** Whether the original assignment can be skipped entirely. */
    canSkipEntirely: boolean;
}

export class MappingStructAssignmentUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'MappingStructAssignmentUpgrader';
    readonly description = 'Expand assignments to structs containing mappings into per-member assignments';
    readonly sourceVersion = '0.6';
    readonly targetVersion = '0.7';

    // Cache for struct definitions.
    private structDefinitions: Map<string, StructDefinition> = new Map();
    
    // Unique ID seed for generated loop counters.
    private loopCounterId = 0;

    // ASTContext
    private context!: ASTContext;

    // Next node ID.
    private nextId = 100000;

    /**
     * Only SourceUnit nodes are supported.
     */
    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit;
    }

    /**
     * Process a SourceUnit.
     */
    process(sourceUnit: SourceUnit, context: ASTContext): void {
        this.context = context;
        this.nextId = context.lastId ? context.lastId + 1 : 100000;

        // Collect struct definitions.
        this.collectStructDefinitions(sourceUnit);
        
        // Rewrite struct-literal initializations for structs that contain mappings.
        this.processStructLiteralInitializations(sourceUnit);

        // Analyze and rewrite assignment nodes.
        this.analyzeAssignments(sourceUnit);
    }

    private getNextId(): number {
        return this.nextId++;
    }

    /**
     * Collect struct definitions.
     */
    private collectStructDefinitions(sourceUnit: SourceUnit): void {
        this.structDefinitions.clear();
        
        const allNodes = sourceUnit.getChildrenBySelector(() => true);
        
        for (const node of allNodes) {
            if (node instanceof StructDefinition) {
                this.structDefinitions.set(node.name, node);
                
                // Also register the contract-qualified name.
                if (node.vScope instanceof ContractDefinition) {
                    const fullName = `${node.vScope.name}.${node.name}`;
                    this.structDefinitions.set(fullName, node);
                }
            }
        }
    }

    /**
     * Analyze assignment nodes.
     */
    private analyzeAssignments(sourceUnit: SourceUnit): void {
        const allNodes = sourceUnit.getChildrenBySelector(() => true);
        
        for (const node of allNodes) {
            if (node instanceof Assignment && node.operator === '=') {
                this.processAssignmentNode(node);
            }
        }
    }

    /**
     * Rewrite struct-literal initializations for structs that contain mappings.
     * 
     * Targets:
     * - State variables: Account internal base = Account({name: "Base", balanceETH: 0});
     *   -> Account internal base; then initialize base.name and base.balanceETH in the constructor
     * - Local variables: Account memory acc = Account({name: "Base", balanceETH: 0});
     *   -> Account memory acc; then assign acc.name and acc.balanceETH separately
     */
    private processStructLiteralInitializations(sourceUnit: SourceUnit): void {
        const allNodes = sourceUnit.getChildrenBySelector(() => true);

        // Group state-variable initializations by contract for constructor insertion.
        const contractInits: Map<ContractDefinition, { varName: string; fieldAssignments: { fieldName: string; value: Expression }[] }[]> = new Map();

        for (const node of allNodes) {
            // Check whether a state variable is initialized with a struct literal.
            if (node instanceof VariableDeclaration && node.stateVariable && node.vValue) {
                const initValue = node.vValue;
                if (initValue instanceof FunctionCall && 
                    (initValue as any).kind === FunctionCallKind.StructConstructorCall) {
                    
                    // Get the struct type name.
                    const structName = this.extractStructNameFromType(initValue.typeString);
                    if (!structName) continue;

                    const structDef = this.structDefinitions.get(structName);
                    if (!structDef || !this.structHasMapping(structDef)) continue;

                    // Extract field names and values.
                    const fieldAssignments = this.extractFieldValues(initValue, structDef);
                    if (!fieldAssignments) continue;

                    // Remove the original initializer.
                    (node as any).vValue = undefined;
                    // Clear the parent reference as well.
                    (initValue as any).parent = undefined;

                    // Find the containing contract.
                    const contract = this.findParentContract(node);
                    if (!contract) continue;

                    if (!contractInits.has(contract)) {
                        contractInits.set(contract, []);
                    }
                    contractInits.get(contract)!.push({
                        varName: node.name,
                        fieldAssignments
                    });

                    console.log(`[MappingStructAssignment] Removed struct-literal initialization from state variable '${node.name}'`);
                }
            }

            // Check whether a local variable is initialized with a struct literal.
            if (node instanceof VariableDeclarationStatement && node.vInitialValue) {
                const initValue = node.vInitialValue;
                if (initValue instanceof FunctionCall &&
                    (initValue as any).kind === FunctionCallKind.StructConstructorCall) {
                    
                    const structName = this.extractStructNameFromType(initValue.typeString);
                    if (!structName) continue;

                    const structDef = this.structDefinitions.get(structName);
                    if (!structDef || !this.structHasMapping(structDef)) continue;

                    const fieldAssignments = this.extractFieldValues(initValue, structDef);
                    if (!fieldAssignments) continue;

                    // Get the variable name.
                    const varDecl = node.vDeclarations[0];
                    if (!varDecl) continue;
                    const varName = varDecl.name;

                    // Remove the original initializer.
                    (node as any).vInitialValue = undefined;
                    // Clear the parent reference as well.
                    (initValue as any).parent = undefined;

                    // Insert member assignments into the parent block.
                    this.insertMemberAssignments(node, varName, fieldAssignments);

                    console.log(`[MappingStructAssignment] Expanded struct-literal initialization for local variable '${varName}'`);
                }
            }
        }

        // Add constructor assignments for each affected contract.
        contractInits.forEach((inits, contract) => {
            this.addAssignmentsToConstructor(contract, inits);
        });
    }

    /**
     * Extract field-name/value pairs from a struct constructor call.
     */
    private extractFieldValues(
        call: FunctionCall,
        structDef: StructDefinition
    ): { fieldName: string; value: Expression }[] | null {
        const fieldNames = (call as any).fieldNames as string[] | undefined;
        const args = call.vArguments;

        if (!args || args.length === 0) return null;

        const result: { fieldName: string; value: Expression }[] = [];

        if (fieldNames && fieldNames.length > 0) {
            // Named arguments: Account({name: "Base", balanceETH: 0})
            for (let i = 0; i < fieldNames.length; i++) {
                const member = structDef.vMembers.find(m => m.name === fieldNames[i]);
                if (member && !(member.vType instanceof Mapping)) {
                    result.push({ fieldName: fieldNames[i], value: args[i] });
                }
            }
        } else {
            // Positional arguments: Account("Base", 0)
            const nonMappingMembers = structDef.vMembers.filter(m => !(m.vType instanceof Mapping));
            for (let i = 0; i < Math.min(args.length, nonMappingMembers.length); i++) {
                result.push({ fieldName: nonMappingMembers[i].name, value: args[i] });
            }
        }

        return result;
    }

    /**
     * Find the containing ContractDefinition.
     */
    private findParentContract(node: ASTNode): ContractDefinition | null {
        let current: ASTNode | undefined = node;
        while (current) {
            if (current instanceof ContractDefinition) {
                return current;
            }
            current = current.parent;
        }
        return null;
    }

    /**
     * Add member assignments to a contract constructor.
     * Create a constructor if none exists.
     */
    private addAssignmentsToConstructor(
        contract: ContractDefinition,
        inits: { varName: string; fieldAssignments: { fieldName: string; value: Expression }[] }[]
    ): void {
        // Look for an existing constructor.
        let ctor = contract.vFunctions.find(
            (fn: FunctionDefinition) => fn.kind === 'constructor' || fn.isConstructor
        );

        if (!ctor) {
            // Create a constructor when necessary.
            ctor = this.createConstructor(contract);
        }

        if (!ctor.vBody) {
            // Create a body block if the constructor does not have one.
            const body = new Block(this.getNextId(), '0:0:0', []);
            (this.context as any).register(body);
            (ctor as any).vBody = body;
            (body as any).parent = ctor;
        }

        const body = ctor.vBody!;
        const src = '0:0:0';

        // Create member assignments for every field of every variable.
        for (const init of inits) {
            for (const { fieldName, value } of init.fieldAssignments) {
                // varName.fieldName = value;
                const varRef = new Identifier(
                    this.getNextId(),
                    src,
                    '', // typeString — not critical for writer
                    undefined,
                    init.varName,
                    -1
                );
                (this.context as any).register(varRef);

                const memberAccess = new MemberAccess(
                    this.getNextId(),
                    src,
                    value.typeString || '',
                    undefined,
                    varRef,
                    fieldName,
                    -1
                );
                (this.context as any).register(memberAccess);
                (varRef as any).parent = memberAccess;

                // Clone the value expression.
                const clonedValue = this.cloneExpression(value);

                const assignment = new Assignment(
                    this.getNextId(),
                    src,
                    value.typeString || '',
                    undefined,
                    '=',
                    memberAccess,
                    clonedValue
                );
                (this.context as any).register(assignment);
                (memberAccess as any).parent = assignment;
                (clonedValue as any).parent = assignment;

                const exprStmt = new ExpressionStatement(
                    this.getNextId(),
                    src,
                    assignment
                );
                (this.context as any).register(exprStmt);
                (assignment as any).parent = exprStmt;

                body.appendChild(exprStmt);
            }
        }

          console.log(`[MappingStructAssignment] Added member assignments to constructor (contract: ${contract.name})`);
    }

    /**
      * Create a constructor for a contract.
     */
    private createConstructor(contract: ContractDefinition): FunctionDefinition {
        const src = '0:0:0';

        // Create an empty block.
        const body = new Block(this.getNextId(), src, []);
        (this.context as any).register(body);

        // Create parameter lists.
        const params = new ParameterList(this.getNextId(), src, []);
        (this.context as any).register(params);
        const returnParams = new ParameterList(this.getNextId(), src, []);
        (this.context as any).register(returnParams);

        // Create the constructor.
        // In Solidity 0.7+, constructor visibility is omitted in the source.
        const ctor = new FunctionDefinition(
            this.getNextId(),
            src,
            contract.id,                  // scope
            FunctionKind.Constructor,      // kind
            '',                            // name
            false,                         // virtual
            FunctionVisibility.Internal,   // ASTWriter omits constructor visibility for 0.7+
            FunctionStateMutability.NonPayable, // stateMutability
            true,                          // Used by ASTWriter when omitting constructor visibility
            params,                        // parameters
            returnParams,                  // returnParameters
            [],                            // modifiers
            undefined,                     // overrideSpecifier
            body                           // body
        );

        (this.context as any).register(ctor);
        (body as any).parent = ctor;
        (params as any).parent = ctor;
        (returnParams as any).parent = ctor;

          // Add it as a child of the contract.
        contract.appendChild(ctor);

          console.log(`[MappingStructAssignment] Created constructor (contract: ${contract.name})`);
        return ctor;
    }

    /**
      * Expand a local struct-literal initialization into member assignments.
      * Insert the generated statements into the parent block's vStatements.
      */
    private insertMemberAssignments(
        varDeclStmt: VariableDeclarationStatement,
        varName: string,
        fieldAssignments: { fieldName: string; value: Expression }[]
    ): void {
        const parent = varDeclStmt.parent;
        if (!parent || !(parent as any).vStatements) return;

        const statements: ASTNode[] = (parent as any).vStatements;
        const stmtIndex = statements.indexOf(varDeclStmt);
        if (stmtIndex === -1) return;

        const src = varDeclStmt.src || '0:0:0';

        // Create and insert member assignments for each field.
        let insertOffset = 1;
        for (const { fieldName, value } of fieldAssignments) {
            const varRef = new Identifier(
                this.getNextId(),
                src,
                '',
                undefined,
                varName,
                -1
            );
            (this.context as any).register(varRef);

            const memberAccess = new MemberAccess(
                this.getNextId(),
                src,
                value.typeString || '',
                undefined,
                varRef,
                fieldName,
                -1
            );
            (this.context as any).register(memberAccess);
            (varRef as any).parent = memberAccess;

            const clonedValue = this.cloneExpression(value);

            const assignment = new Assignment(
                this.getNextId(),
                src,
                value.typeString || '',
                undefined,
                '=',
                memberAccess,
                clonedValue
            );
            (this.context as any).register(assignment);
            (memberAccess as any).parent = assignment;
            (clonedValue as any).parent = assignment;

            const exprStmt = new ExpressionStatement(
                this.getNextId(),
                src,
                assignment
            );
            (this.context as any).register(exprStmt);
            (assignment as any).parent = exprStmt;
            (exprStmt as any).parent = parent;

            statements.splice(stmtIndex + insertOffset, 0, exprStmt);
            insertOffset++;
        }
    }

    /**
     * Clone an expression.
     */
    private cloneExpression(expr: Expression): Expression {
        const src = expr.src || '0:0:0';

        if (expr instanceof Literal) {
            const clone = new Literal(
                this.getNextId(),
                src,
                expr.typeString,
                undefined,
                expr.kind,
                expr.hexValue,
                expr.value
            );
            (this.context as any).register(clone);
            return clone;
        }

        if (expr instanceof Identifier) {
            const clone = new Identifier(
                this.getNextId(),
                src,
                expr.typeString,
                undefined,
                expr.name,
                expr.referencedDeclaration
            );
            (this.context as any).register(clone);
            return clone;
        }

        if (expr instanceof MemberAccess) {
            const baseClone = this.cloneExpression(expr.vExpression);
            const clone = new MemberAccess(
                this.getNextId(),
                src,
                expr.typeString,
                undefined,
                baseClone,
                expr.memberName,
                expr.referencedDeclaration
            );
            (this.context as any).register(clone);
            (baseClone as any).parent = clone;
            return clone;
        }

        if (expr instanceof IndexAccess) {
            const baseClone = this.cloneExpression(expr.vBaseExpression);
            const indexClone = expr.vIndexExpression
                ? this.cloneExpression(expr.vIndexExpression)
                : undefined;
            const clone = new IndexAccess(
                this.getNextId(),
                src,
                expr.typeString,
                undefined,
                baseClone,
                indexClone
            );
            (this.context as any).register(clone);
            (baseClone as any).parent = clone;
            if (indexClone) (indexClone as any).parent = clone;
            return clone;
        }

          // Fallback: return the original expression.
        return expr;
    }

    /**
      * Extract a struct name from typeString.
     * "struct Accounting.Account memory" → "Account"
     */
    private extractStructNameFromType(typeString: string): string | null {
        const match = typeString.match(/struct\s+(?:(\w+)\.)?(\w+)/);
        return match ? match[2] : null;
    }

    /**
     * Perform the actual AST rewrite for an Assignment node.
     * Expands assignments to structs containing mappings into per-member assignments.
     */
    private processAssignmentNode(assignment: Assignment): void {
        const result = this.analyzeAssignment(assignment);
        if (!result || result.canSkipEntirely) return;

        // Find the parent ExpressionStatement.
        const exprStmt = assignment.parent;
        if (!(exprStmt instanceof ExpressionStatement)) return;

        const parentBlock = exprStmt.parent;
        if (!parentBlock || !(parentBlock as any).vStatements) return;

        const statements: ASTNode[] = (parentBlock as any).vStatements;
        const stmtIndex = statements.indexOf(exprStmt);
        if (stmtIndex === -1) return;

        const src = assignment.src || '0:0:0';
        const lhsExpr = assignment.vLeftHandSide;
        const rhsExpr = assignment.vRightHandSide;

        // Resolve the struct definition.
        const structMatch = lhsExpr.typeString.match(/struct\s+(?:(\w+)\.)?(\w+)/);
        if (!structMatch) return;
        const structDef = this.structDefinitions.get(structMatch[2]);
        if (!structDef) return;

        // Build member-by-member assignments.
        const newStatements: ExpressionStatement[] = [];

        for (const member of structDef.vMembers) {
            // Skip mapping members.
            if (member.vType instanceof Mapping) continue;

            // lhs.member = rhs.member
            const lhsClone = this.cloneExpression(lhsExpr);
            const rhsClone = this.cloneExpression(rhsExpr);

            const lhsMember = new MemberAccess(
                this.getNextId(), src, member.typeString, undefined,
                lhsClone, member.name, -1
            );
            (this.context as any).register(lhsMember);
            (lhsClone as any).parent = lhsMember;

            const rhsMember = new MemberAccess(
                this.getNextId(), src, member.typeString, undefined,
                rhsClone, member.name, -1
            );
            (this.context as any).register(rhsMember);
            (rhsClone as any).parent = rhsMember;

            const memberAssign = new Assignment(
                this.getNextId(), src, member.typeString, undefined,
                '=', lhsMember, rhsMember
            );
            (this.context as any).register(memberAssign);
            (lhsMember as any).parent = memberAssign;
            (rhsMember as any).parent = memberAssign;

            const memberStmt = new ExpressionStatement(
                this.getNextId(), src, memberAssign
            );
            (this.context as any).register(memberStmt);
            (memberAssign as any).parent = memberStmt;
            (memberStmt as any).parent = parentBlock;

            newStatements.push(memberStmt);
        }

        // Replace the original assignment with the expanded statements.
        statements.splice(stmtIndex, 1, ...newStatements);

        console.log(`[MappingStructAssignment] Expanded assignment: ${this.getExpressionString(lhsExpr)}`);
    }

    /**
     * Analyze a single assignment.
     */
    private analyzeAssignment(assignment: Assignment): AssignmentExpansionResult | null {
        // Get type information.
        const typeString = assignment.vLeftHandSide.typeString;
        
        // Check whether this is a struct type.
        const structMatch = typeString.match(/struct\s+(?:(\w+)\.)?(\w+)/);
        if (!structMatch) {
            return null;
        }
        
        const structName = structMatch[2];
        const structDef = this.structDefinitions.get(structName);
        
        if (!structDef) {
            return null;
        }
        
        // Check whether the struct contains mappings.
        if (!this.structHasMapping(structDef)) {
            return null;
        }
        
        // Expand the assignment.
        return this.expandAssignment(
            this.getExpressionString(assignment.vLeftHandSide),
            this.getExpressionString(assignment.vRightHandSide),
            structDef
        );
    }

    /**
     * Check recursively whether a struct contains mappings.
     */
    structHasMapping(structDef: StructDefinition): boolean {
        for (const member of structDef.vMembers) {
            if (member.vType instanceof Mapping) {
                return true;
            }
            
            // Check nested structs as well.
            if (member.vType instanceof UserDefinedTypeName) {
                const nestedStructName = this.extractStructName(member.typeString);
                if (nestedStructName) {
                    const nestedStruct = this.structDefinitions.get(nestedStructName);
                    if (nestedStruct && this.structHasMapping(nestedStruct)) {
                        return true;
                    }
                }
            }
        }
        return false;
    }

    /**
     * Expand an assignment.
     */
    expandAssignment(
        lhsBase: string,
        rhsBase: string,
        structDef: StructDefinition,
        depth: number = 0
    ): AssignmentExpansionResult {
        const assignments: ExpandedAssignment[] = [];
        const codeLines: string[] = [];
        let needsForLoop = false;
        let hasNonMappingMember = false;
        
        for (const member of structDef.vMembers) {
            const memberName = member.name;
            const lhs = `${lhsBase}.${memberName}`;
            const rhs = `${rhsBase}.${memberName}`;
            const typeName = member.typeString;
            
            // Skip mapping fields.
            if (member.vType instanceof Mapping) {
                assignments.push({
                    lhs,
                    rhs,
                    memberName,
                    typeName,
                    skipped: true,
                    depth
                });
                codeLines.push(`// ${lhs} = ${rhs}; // Skipped: mapping cannot be copied`);
                continue;
            }
            
            hasNonMappingMember = true;
            
            // Handle nested structs.
            const nestedStructName = this.extractStructName(typeName);
            if (nestedStructName) {
                const nestedStruct = this.structDefinitions.get(nestedStructName);
                if (nestedStruct && this.structHasMapping(nestedStruct)) {
                    // Expand recursively.
                    const nestedResult = this.expandAssignment(lhs, rhs, nestedStruct, depth + 1);
                    assignments.push(...nestedResult.assignments);
                    codeLines.push(...nestedResult.code.split('\n'));
                    needsForLoop = needsForLoop || nestedResult.needsForLoop;
                    continue;
                }
            }
            
            // Handle arrays.
            if (this.isArrayType(typeName)) {
                const elementType = this.getArrayElementType(typeName);
                const elementStructName = this.extractStructName(elementType);
                
                if (elementStructName) {
                    const elementStruct = this.structDefinitions.get(elementStructName);
                    if (elementStruct && this.structHasMapping(elementStruct)) {
                        // Expand with a for loop when array elements are structs containing mappings.
                        needsForLoop = true;
                        const loopVar = this.generateLoopVariable();
                        const forLoopCode = this.generateForLoop(
                            lhs,
                            rhs,
                            loopVar,
                            elementStruct,
                            depth
                        );
                        codeLines.push(forLoopCode);
                        assignments.push({
                            lhs,
                            rhs,
                            memberName,
                            typeName,
                            skipped: false,
                            depth
                        });
                        continue;
                    }
                }
                
                // Arrays without nested mapping structs can be copied directly.
                assignments.push({
                    lhs,
                    rhs,
                    memberName,
                    typeName,
                    skipped: false,
                    depth
                });
                codeLines.push(`${this.indent(depth)}${lhs} = ${rhs};`);
                continue;
            }
            
            // Primitive fields use direct assignment.
            assignments.push({
                lhs,
                rhs,
                memberName,
                typeName,
                skipped: false,
                depth
            });
            codeLines.push(`${this.indent(depth)}${lhs} = ${rhs};`);
        }
        
        return {
            assignments,
            code: codeLines.join('\n'),
            needsForLoop,
            canSkipEntirely: !hasNonMappingMember
        };
    }

    /**
     * Generate a for loop.
     */
    generateForLoop(
        lhsArray: string,
        rhsArray: string,
        loopVar: string,
        elementStruct: StructDefinition,
        depth: number
    ): string {
        const indent = this.indent(depth);
        const innerIndent = this.indent(depth + 1);
        
        // Expression used to read the array length.
        const lengthExpr = `${rhsArray}.length`;
        
        // Array element access expressions.
        const lhsElement = `${lhsArray}[${loopVar}]`;
        const rhsElement = `${rhsArray}[${loopVar}]`;
        
        // Expand the element assignment.
        const elementExpansion = this.expandAssignment(
            lhsElement,
            rhsElement,
            elementStruct,
            depth + 1
        );
        
        // Loop body code, with indentation adjusted.
        const bodyCode = elementExpansion.code
            .split('\n')
            .map(line => innerIndent + line.trim())
            .join('\n');
        
        return `${indent}for (uint256 ${loopVar} = 0; ${loopVar} < ${lengthExpr}; ${loopVar}++) {
${bodyCode}
${indent}}`;
    }

    /**
     * Generate a loop variable name.
     */
    private generateLoopVariable(): string {
        return `_i${this.loopCounterId++}`;
    }

    /**
     * Generate indentation.
     */
    private indent(depth: number): string {
        return '    '.repeat(depth);
    }

    /**
     * Get a string representation of an expression.
     */
    private getExpressionString(expr: ASTNode): string {
        if (expr instanceof Identifier) {
            return expr.name;
        }
        if (expr instanceof MemberAccess) {
            const base = this.getExpressionString(expr.vExpression);
            return `${base}.${expr.memberName}`;
        }
        if (expr instanceof IndexAccess) {
            const base = this.getExpressionString(expr.vBaseExpression);
            const index = expr.vIndexExpression 
                ? this.getExpressionString(expr.vIndexExpression) 
                : '';
            return `${base}[${index}]`;
        }
          // Fallback.
        return (expr as any).name || 'unknown';
    }

    /**
      * Extract a struct name from a type string.
      */
    extractStructName(typeString: string): string | null {
        const match = typeString.match(/struct\s+(?:(\w+)\.)?(\w+)/);
        return match ? match[2] : null;
    }

    /**
     * Check whether a type is an array type.
     */
    isArrayType(typeString: string): boolean {
        return typeString.includes('[]') || /\[\d+\]/.test(typeString);
    }

    /**
     * Get the element type of an array.
     */
    getArrayElementType(typeString: string): string {
        // "Type[]" -> "Type" or "Type[N]" -> "Type"
        return typeString.replace(/\[\d*\]\s*(storage|memory|calldata)?$/, '').trim();
    }

    /**
     * Get type information for a member.
     */
    getMemberTypeInfo(member: VariableDeclaration): MemberTypeInfo {
        const typeName = member.typeString;
        const isMapping = member.vType instanceof Mapping;
        const isArray = this.isArrayType(typeName);
        const structName = this.extractStructName(typeName);
        const isStruct = structName !== null && !isMapping;
        
        const info: MemberTypeInfo = {
            name: member.name,
            typeName,
            isMapping,
            isStruct,
            isArray,
            structName: isStruct ? structName : undefined
        };
        
        if (isArray) {
            const elementType = this.getArrayElementType(typeName);
            info.elementType = {
                name: 'element',
                typeName: elementType,
                isMapping: false,
                isStruct: this.extractStructName(elementType) !== null,
                isArray: this.isArrayType(elementType),
                structName: this.extractStructName(elementType) || undefined
            };
        }
        
        return info;
    }
}

/**
 * Utility function for generating expanded assignment code.
 */
export function expandStructAssignment(
    lhs: string,
    rhs: string,
    members: { name: string; typeName: string; isMapping: boolean }[]
): string {
    const lines: string[] = [];
    
    for (const member of members) {
        if (member.isMapping) {
            lines.push(`// ${lhs}.${member.name} = ${rhs}.${member.name}; // Skipped: mapping cannot be copied`);
        } else {
            lines.push(`${lhs}.${member.name} = ${rhs}.${member.name};`);
        }
    }
    
    return lines.join('\n');
}

/**
 * Check whether assignment expansion is required.
 */
export function needsAssignmentExpansion(
    members: { name: string; typeName: string; isMapping: boolean }[]
): boolean {
    return members.some(m => m.isMapping);
}

/**
 * Get a summary of the expanded assignments.
 */
export function getExpansionSummary(
    result: AssignmentExpansionResult
): { total: number; copied: number; skipped: number } {
    const total = result.assignments.length;
    const skipped = result.assignments.filter(a => a.skipped).length;
    const copied = total - skipped;
    
    return { total, copied, skipped };
}
