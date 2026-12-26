import {afterEach, expect, it, vi} from 'vitest';
import {cooldown, recordSuccess, updateSupport} from '../src/support-policy';
import {saveDownload} from '../src/download-client';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('skips five successful saves and applies a strict 10% draw from the sixth', () => {
  const random = vi.fn(() => .09999);
  for (let successes=0; successes<5; successes++) {
    expect(recordSuccess({successes},0,random).invite).toBe(false);
  }
  expect(random).not.toHaveBeenCalled();
  expect(recordSuccess({successes:5},0,random).invite).toBe(true);
  expect(recordSuccess({successes:5},0,()=>.1).invite).toBe(false);
});

it('waits seven full days and honors permanent opt-out', () => {
  expect(cooldown).toBe(604800000);
  const {next} = recordSuccess({successes:5},0,()=>0);
  expect(recordSuccess(next,cooldown-1,()=>0).invite).toBe(false);
  expect(recordSuccess(next,cooldown,()=>0).invite).toBe(true);
  expect(recordSuccess({...next,muted:true},cooldown*50,()=>0).invite).toBe(false);
});

it('serializes concurrent exports across panels and persists the opt-out',async()=>{
  const storage = {supportPreferences:{successes:5,muted:false}};
  vi.stubGlobal('chrome',{storage:{local:{get:async()=>structuredClone(storage),set:async(value:object)=>Object.assign(storage,value)}}});
  vi.spyOn(Math,'random').mockReturnValue(0);
  expect(await Promise.all([updateSupport(false),updateSupport(false)])).toEqual([true,false]);
  expect(storage.supportPreferences.successes).toBe(7);
  await updateSupport(true);
  expect(storage.supportPreferences.muted).toBe(true);
  expect(await updateSupport(false)).toBe(false);
});

it('only counts completed downloads, once per operation',async()=>{
  const payload = {type:'DOWNLOAD',format:'md',filename:'test.md',content:'test'} as const;
  const saved = vi.fn();
  const send = vi.fn().mockResolvedValueOnce({ok:true,id:1}).mockResolvedValueOnce({ok:false,error:'cancelled'})
    .mockResolvedValueOnce({ok:true,id:2}).mockResolvedValueOnce({unconfirmed:true})
    .mockResolvedValueOnce({ok:true,id:3}).mockResolvedValueOnce({ok:true,state:'complete'});
  vi.stubGlobal('chrome',{runtime:{sendMessage:send}});
  const run = () => saveDownload(payload,vi.fn(),undefined,saved);
  await expect(run()).rejects.toThrow('cancelled');
  await run();
  expect(saved).not.toHaveBeenCalled();
  await run();
  expect(saved).toHaveBeenCalledOnce();
});
