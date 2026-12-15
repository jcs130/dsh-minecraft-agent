/** Refresh the compatibility reader only. No upstream checkout is required
 * to build, install, or run the plugin. Inputs are pinned Git objects. */
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { posix } from 'node:path';

const revision='c9d792539580fcbbf2ab59cb6b3c6dac932e9e8e';
const checkout=process.argv[2];
if (!checkout) throw Error('Supply the path to a GitHub World clone containing '+revision);
function blob(path) {
  return execFileSync('git',['-C',checkout,'show',revision+':'+path],
    {encoding:'utf8',windowsHide:true}).replaceAll('\r\n','\n');
}
const file='integrations/qiandengji/engine/cooperation.ts';
const base='https://github.com/jcs130/cortico-world-qiandengji/blob/'+revision+'/';
const display='integrations/qiandengji/engine/companion-view.ts';
const source=base+file+'\n'+base+display;
const license=blob('LICENSE').trimEnd()+'\n';
const result=await build({
  stdin:{contents:"export { Cooperation } from './cooperation.ts';export {companionFields,companionTerminology,presentCensus,companionNotice,censusLine} from './companion-view.ts'",sourcefile:'party-reader.ts'},
  bundle:true, write:false, platform:'node',format:'esm',target:'node24',treeShaking:true,
  banner:{js:'/*! '+source+'\n'+license+'*/'},
  plugins:[{name:'github-objects',setup(b){
    b.onResolve({filter:/^node:/},args=>({path:args.path,external:true}));
    b.onResolve({filter:/^\./},args=>{
      const path=posix.join(posix.dirname(args.namespace==='github'?args.importer:file),args.path);
      if(!path.startsWith('integrations/qiandengji/')||!/^[-a-z0-9_./]+\.ts$/i.test(path))
        throw Error('Unexpected extension source '+path);
      return {namespace:'github',path};
    });
    b.onLoad({filter:/.*/,namespace:'github'},args=>({contents:blob(args.path),loader:'ts'}));
  }}],
});
const dest=new URL('../src/qiandengji/',import.meta.url);
writeFileSync(new URL('LICENSE.cooperation',dest),license);
writeFileSync(new URL('cooperation.mjs',dest),result.outputFiles[0].contents);
console.log('Updated the optional party reader from '+revision);
