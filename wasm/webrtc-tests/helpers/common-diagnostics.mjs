import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {runInThisContext} from 'node:vm';
const require=createRequire(import.meta.url);
export const DiagnosticHistory=require('../../platform/diagnostic-history.js');
const source=readFileSync(new URL('../../platform/diagnostic-hints.js',import.meta.url),'utf8');
export const DiagnosticHints=runInThisContext('(function(DiagnosticHistory){'+source+';return DiagnosticHints;})')(DiagnosticHistory);
