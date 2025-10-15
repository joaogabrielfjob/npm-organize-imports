#!/usr/bin/env node

const fs = require('fs').promises;
const path = require('path');
const { glob } = require('glob');

// ANSI color codes for better logging
const colors = {
  reset: '\x1b[0m',
  green: '\x1b[32m',
  blue: '\x1b[34m',
  yellow: '\x1b[33m',
  red: '\x1b[31m',
  cyan: '\x1b[36m',
  gray: '\x1b[90m'
};

function log(message, color = 'reset') {
  console.log(`${colors[color]}${message}${colors.reset}`);
}

// Parse command line arguments
function parseArgs() {
  const args = process.argv.slice(2);
  const options = {
    batchSize: 10,
    dryRun: false,
    help: false
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    
    if (arg === '--dry-run' || arg === '-d') {
      options.dryRun = true;
    } else if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg === '--batch-size' || arg === '-b') {
      options.batchSize = parseInt(args[++i]) || 10;
    } else if (!isNaN(parseInt(arg))) {
      options.batchSize = parseInt(arg);
    }
  }

  return options;
}

function showHelp() {
  console.log(`
╔════════════════════════════════════════╗
║   Organize Imports - VSCode Edition   ║
╚════════════════════════════════════════╝

Usage: organize-imports [options]

Options:
  -b, --batch-size <n>    Number of files to process in parallel (default: 10)
  -d, --dry-run           Preview changes without writing to files
  -h, --help              Show this help message

Examples:
  organize-imports                    # Process with default settings
  organize-imports --batch-size 20    # Process 20 files at a time
  organize-imports --dry-run          # Preview what would change
  organize-imports -b 5 -d            # Dry run with batch size 5
`);
}

// Find all relevant files
async function findFiles(rootDir) {
  log('\n📁 Step 1: Finding all JavaScript/TypeScript files...', 'blue');
  
  const patterns = [
    '**/*.ts',
    '**/*.tsx',
    '**/*.js',
    '**/*.jsx',
    '**/*.mts',
    '**/*.cts'
  ];

  const ignorePatterns = [
    '**/node_modules/**',
    '**/dist/**',
    '**/build/**',
    '**/.next/**',
    '**/coverage/**',
    '**/*.min.js',
    '**/*.d.ts'
  ];

  const allFiles = [];
  
  for (const pattern of patterns) {
    const files = await glob(pattern, {
      cwd: rootDir,
      absolute: true,
      ignore: ignorePatterns,
      nodir: true
    });
    allFiles.push(...files);
  }

  const uniqueFiles = [...new Set(allFiles)];
  log(`✓ Found ${uniqueFiles.length} files`, 'green');
  
  return uniqueFiles;
}

// Find tsconfig.json
async function findTsConfig(rootDir) {
  const possiblePaths = [
    path.join(rootDir, 'tsconfig.json'),
    path.join(rootDir, 'jsconfig.json')
  ];

  for (const configPath of possiblePaths) {
    try {
      await fs.access(configPath);
      return configPath;
    } catch {
      // Continue to next path
    }
  }

  return null;
}

// Load TypeScript config
function loadTsConfig(configPath) {
  if (!configPath) return null;

  const ts = require('typescript');
  const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
  
  if (configFile.error) {
    log(`⚠️  Warning: Could not read ${path.basename(configPath)}`, 'yellow');
    return null;
  }

  const parsedConfig = ts.parseJsonConfigFileContent(
    configFile.config,
    ts.sys,
    path.dirname(configPath)
  );

  return parsedConfig.options;
}

// Process files in batches
async function organizeImportsInBatches(files, options, compilerOptions) {
  const action = options.dryRun ? 'Checking' : 'Organizing';
  log(`\n🔧 Step 2: ${action} imports in batches of ${options.batchSize}...`, 'blue');
  
  if (options.dryRun) {
    log('   (DRY RUN - no files will be modified)', 'yellow');
  }
  
  const totalFiles = files.length;
  let processed = 0;
  let succeeded = 0;
  let failed = 0;
  let unchanged = 0;
  let changedFiles = [];

  for (let i = 0; i < files.length; i += options.batchSize) {
    const batch = files.slice(i, i + options.batchSize);
    const batchNumber = Math.floor(i / options.batchSize) + 1;
    const totalBatches = Math.ceil(files.length / options.batchSize);
    
    log(`\n📦 Processing batch ${batchNumber}/${totalBatches} (${batch.length} files)`, 'cyan');
    
    const promises = batch.map(async (file) => {
      try {
        const result = await organizeImportsForFile(file, options, compilerOptions);
        
        if (result.changed) {
          succeeded++;
          if (options.dryRun) {
            changedFiles.push(file);
          }
        } else {
          unchanged++;
        }
        
        return { file, success: true, changed: result.changed, error: null };
      } catch (error) {
        failed++;
        return { file, success: false, changed: false, error: error.message };
      }
    });

    const results = await Promise.all(promises);
    
    // Log results for this batch
    results.forEach(result => {
      const fileName = path.basename(result.file);
      const relativePath = path.relative(process.cwd(), result.file);
      
      if (!result.success) {
        log(`  ✗ ${fileName} - ${result.error}`, 'red');
      } else if (result.changed) {
        const prefix = options.dryRun ? 'Would change' : 'Updated';
        log(`  ✓ ${prefix}: ${relativePath}`, 'green');
      } else {
        log(`  ○ ${fileName} (no changes needed)`, 'gray');
      }
    });

    processed += batch.length;
    log(`Progress: ${processed}/${totalFiles} files processed`, 'yellow');
  }

  return { 
    total: totalFiles, 
    succeeded, 
    failed, 
    unchanged,
    changedFiles 
  };
}

// Organize imports for a single file using TypeScript API
async function organizeImportsForFile(filePath, options, compilerOptions) {
  // Read the original file content
  const originalContent = await fs.readFile(filePath, 'utf8');
  
  // Check if file is likely valid TypeScript/JavaScript
  if (!isValidSourceFile(originalContent)) {
    throw new Error('File appears to be minified or invalid');
  }
  
  try {
    const newContent = await organizeImportsUsingTypeScript(
      filePath, 
      originalContent,
      compilerOptions
    );

    // Check if content actually changed
    if (newContent === originalContent) {
      return { changed: false };
    }

    // If dry run, don't write to disk
    if (options.dryRun) {
      return { changed: true };
    }

    // Save the file with organized imports
    await fs.writeFile(filePath, newContent, 'utf8');
    return { changed: true };
    
  } catch (error) {
    // Provide more descriptive error messages
    if (error.message.includes('syntax')) {
      throw new Error('Syntax error in file');
    } else if (error.message.includes('parse')) {
      throw new Error('Unable to parse file');
    } else {
      throw new Error(`Failed to organize imports: ${error.message}`);
    }
  }
}

// Check if file is valid (not minified)
function isValidSourceFile(content) {
  const lines = content.split('\n');
  
  // If file has very long lines, it might be minified
  const hasVeryLongLines = lines.some(line => line.length > 500);
  if (hasVeryLongLines && lines.length < 10) {
    return false;
  }
  
  return true;
}

// Use TypeScript API to organize imports
async function organizeImportsUsingTypeScript(filePath, content, compilerOptions) {
  const ts = require('typescript');
  
  // Create a language service for this file
  const languageService = createLanguageService(filePath, content, compilerOptions);
  
  // Get organize imports changes
  const fileTextChanges = languageService.organizeImports(
    { 
      type: 'file', 
      fileName: filePath 
    },
    { 
      newLineCharacter: '\n',
      convertTabsToSpaces: true,
      tabSize: 2,
      indentSize: 2,
      insertSpaceAfterCommaDelimiter: true,
      insertSpaceAfterOpeningAndBeforeClosingNonemptyBraces: true
    },
    {}
  );

  if (!fileTextChanges || fileTextChanges.length === 0) {
    return content;
  }

  let newContent = content;
  
  // Apply all text changes
  for (const change of fileTextChanges) {
    if (change.textChanges && change.textChanges.length > 0) {
      // Sort changes in reverse order to maintain positions
      const sortedChanges = [...change.textChanges].sort((a, b) => 
        b.span.start - a.span.start
      );
      
      for (const textChange of sortedChanges) {
        const before = newContent.substring(0, textChange.span.start);
        const after = newContent.substring(textChange.span.start + textChange.span.length);
        newContent = before + textChange.newText + after;
      }
    }
  }

  // Fix formatting issues
  newContent = fixImportFormatting(newContent);
  
  return newContent;
}

// Fix common formatting issues in imports
function fixImportFormatting(content) {
  // Split into lines to process imports more carefully
  const lines = content.split('\n');
  const fixedLines = lines.map(line => {
    // Only fix import/export lines
    if (line.trim().startsWith('import ') || line.trim().startsWith('export ')) {
      // Fix: ,type -> , type (space after comma before type keyword)
      line = line.replace(/,\s*type\s+/g, ', type ');
      
      // Fix: ,something -> , something (space after comma in import lists)
      // But only within braces {}
      line = line.replace(/\{([^}]+)\}/g, (match, inner) => {
        // Add space after commas if missing
        const fixed = inner.replace(/,(\S)/g, ', $1');
        return `{${fixed}}`;
      });
    }
    return line;
  });
  
  return fixedLines.join('\n');
}

// Create a TypeScript language service with proper configuration
function createLanguageService(fileName, content, compilerOptions) {
  const ts = require('typescript');
  
  const files = new Map([[fileName, content]]);
  
  // Use provided compiler options or defaults
  const options = compilerOptions || {
    module: ts.ModuleKind.ESNext,
    target: ts.ScriptTarget.ESNext,
    jsx: ts.JsxEmit.React,
    allowJs: true,
    checkJs: false,
    esModuleInterop: true,
    skipLibCheck: true,
    moduleResolution: ts.ModuleResolutionKind.NodeJs
  };
  
  const servicesHost = {
    getScriptFileNames: () => [fileName],
    getScriptVersion: () => '1',
    getScriptSnapshot: (name) => {
      const text = files.get(name);
      return text ? ts.ScriptSnapshot.fromString(text) : undefined;
    },
    getCurrentDirectory: () => path.dirname(fileName),
    getCompilationSettings: () => options,
    getDefaultLibFileName: (opts) => ts.getDefaultLibFilePath(opts),
    fileExists: ts.sys.fileExists,
    readFile: ts.sys.readFile,
    readDirectory: ts.sys.readDirectory,
    directoryExists: ts.sys.directoryExists,
    getDirectories: ts.sys.getDirectories
  };

  return ts.createLanguageService(servicesHost, ts.createDocumentRegistry());
}

// Main function
async function main() {
  const options = parseArgs();

  if (options.help) {
    showHelp();
    return;
  }

  log('╔════════════════════════════════════════╗', 'cyan');
  log('║   Organize Imports - VSCode Edition   ║', 'cyan');
  log('╚════════════════════════════════════════╝', 'cyan');

  // Get the current working directory
  const rootDir = process.cwd();
  log(`\n📂 Working directory: ${rootDir}`, 'yellow');

  // Check if TypeScript is installed
  try {
    require.resolve('typescript');
  } catch (error) {
    log('\n❌ Error: TypeScript is not installed', 'red');
    log('Please install TypeScript: npm install --save-dev typescript', 'yellow');
    process.exit(1);
  }

  try {
    // Find and load tsconfig.json
    const tsConfigPath = await findTsConfig(rootDir);
    let compilerOptions = null;
    
    if (tsConfigPath) {
      log(`✓ Found ${path.basename(tsConfigPath)}`, 'green');
      compilerOptions = loadTsConfig(tsConfigPath);
    } else {
      log('⚠️  No tsconfig.json found, using default settings', 'yellow');
    }

    // Step 1: Find all files
    const files = await findFiles(rootDir);

    if (files.length === 0) {
      log('\n⚠️  No JavaScript/TypeScript files found', 'yellow');
      return;
    }

    // Step 2: Organize imports in batches
    log(`\n⚙️  Batch size: ${options.batchSize}`, 'yellow');
    
    const results = await organizeImportsInBatches(files, options, compilerOptions);

    // Step 3: Show summary
    log('\n' + '═'.repeat(50), 'cyan');
    log('📊 Summary:', 'blue');
    log(`   Total files: ${results.total}`, 'yellow');
    log(`   ✓ ${options.dryRun ? 'Would change' : 'Changed'}: ${results.succeeded}`, 'green');
    log(`   ○ Unchanged: ${results.unchanged}`, 'gray');
    if (results.failed > 0) {
      log(`   ✗ Failed: ${results.failed}`, 'red');
    }
    log('═'.repeat(50), 'cyan');
    
    if (options.dryRun && results.succeeded > 0) {
      log('\n💡 Run without --dry-run to apply changes', 'yellow');
    } else {
      log('\n✨ Done!', 'green');
    }

  } catch (error) {
    log(`\n❌ Error: ${error.message}`, 'red');
    process.exit(1);
  }
}

// Run the script
if (require.main === module) {
  main().catch(error => {
    log(`\n❌ Unexpected error: ${error.message}`, 'red');
    console.error(error);
    process.exit(1);
  });
}

module.exports = { main, findFiles, organizeImportsInBatches };