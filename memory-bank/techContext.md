# Technical Context - Mem-JQ

## Technology Stack

### Core Dependencies
- **TypeScript 5.0+** - Type-safe development with ESNext modules
- **Node.js 18+** - Runtime environment for MCP server
- **@modelcontextprotocol/sdk ^1.0.0** - Official MCP server framework
- **jq (system dependency)** - Command-line JSON processor for queries

### Build System
- **npm** - Package management and build scripts
- **tsc** - TypeScript compiler with ESNext target
- **ESModules** - Modern module system for Node.js compatibility

## Architecture Patterns

### MCP Server Design
```typescript
// Single-tool MCP server pattern
class MemJQServer {
  - server: Server              // MCP protocol handler
  - projectsPath: string        // Path to Claude Code data
  - setupToolHandlers()         // Tool registration
  - executeJQQuery()            // Core query logic
  - runJQQuery()               // jq subprocess execution
}
```

### Data Processing Pipeline
1. **File Discovery** - Scan ~/.claude/projects for JSONL files
2. **Content Loading** - Read and parse individual JSONL lines
3. **Object Filtering** - Ensure only valid objects reach jq
4. **Array Serialization** - Convert to single JSON array for jq
5. **Query Execution** - Spawn jq subprocess with query
6. **Result Processing** - Parse and format query results

### Security Model
- **Content Filtering** - Sanitize file paths to ~/relative format
- **Query Validation** - Basic pattern checking for dangerous operations
- **Result Limiting** - Maximum 1000 results per query
- **Safe Mode** - Optional sensitive content filtering (default: enabled)

## Data Structure Understanding

### Claude Code JSONL Format
```typescript
interface ConversationMessage {
  // Core identification
  uuid: string;                    // Unique message ID
  sessionId: string;               // Conversation session
  parentUuid: string | null;       // Threading relationship
  
  // Temporal and context
  timestamp: string;               // ISO 8601 format
  cwd: string;                     // Working directory
  version: string;                 // Claude Code version
  gitBranch: string;              // Git branch context
  
  // Message classification
  type: "user" | "assistant" | "system" | "summary";
  userType?: "external";
  isSidechain: boolean;
  isMeta?: boolean;
  
  // Content payload
  message?: {
    role: "user" | "assistant";
    content: string | ContentBlock[];  // Varied structure
  };
  
  // Tool execution results
  toolUseResult?: ToolResult;
}
```

### Query Data Access Patterns
- **Metadata Fields**: Direct access (`.type`, `.timestamp`, `.sessionId`)
- **Message Content**: Requires type checking (`.message.content`)
- **Tool Results**: Nested structure (`.toolUseResult.content`)
- **Array Content**: Use `tostring | test()` for search across types

## Performance Characteristics

### Current Benchmarks
- **Dataset Size**: 87,029 conversation entries across 29 projects
- **Query Response**: 8-15 seconds for complex operations
- **Memory Usage**: ~500MB peak for full dataset processing
- **Connection Stability**: Occasional timeouts on very complex queries

### Optimization Strategies
- **Time Filtering**: Always use timestamp bounds for large queries
- **Type Checking**: Validate data types before property access
- **Project Filtering**: Use project parameter to reduce dataset size
- **Result Limiting**: Keep limits reasonable (≤100 for interactive use)

## Development Environment

### File Structure
```
mem-jq/
├── src/index.ts              # Main MCP server implementation
├── package.json              # Dependencies and scripts
├── tsconfig.json             # TypeScript configuration
├── dist/                     # Compiled JavaScript output
├── memory-bank/              # Project documentation
└── node_modules/             # Dependencies
```

### Build Commands
```bash
npm install                   # Install dependencies
npm run build                 # TypeScript compilation
npm run dev                   # Build and run (development)
npm start                     # Run compiled server
```

### Integration Commands
```bash
claude mcp add-json --scope user mem-jq \
  '{"command": "node", "args": ["/path/to/mem-jq/dist/index.js"]}'
```

## Known Technical Constraints

### jq Query Limitations
- **Array Indexing**: Unreliable due to varied content structure
- **Complex Nesting**: Deep object access can cause timeouts
- **Large Results**: Connection drops on very large result sets
- **Type Safety**: Must validate types before property access

### System Dependencies
- **jq Installation**: Must be available in system PATH
- **Node.js Version**: Requires 18+ for ES modules support
- **Memory Availability**: Large datasets require sufficient RAM
- **File Permissions**: Must read from ~/.claude/projects directory

### Performance Bottlenecks
- **Full Dataset Queries**: 87K+ entries take 8-15 seconds
- **Complex Transformations**: Nested operations cause timeouts
- **Connection Handling**: MCP protocol can disconnect on long operations
- **Memory Pressure**: Very large result sets may cause issues