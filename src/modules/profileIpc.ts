import { ipcMain } from 'electron';
import { fileURLToPath } from 'url';
import * as path from 'path';
import type { PlayProfileResult } from '../shared/playProfiles';
import { assertProfileName, isProfileServer } from '../shared/playProfiles';
import { getProfileRuntime } from './profileRuntime';
import type { ProfileRuntime } from './profileRuntime';
import {readProfileHomeworkProgress} from './profileHomeworkProgress';
import {readProfilePendingDetails} from './profilePendingPreview';
import * as config from './config';
import {log} from './logger';

/** 기능 계약 — 관리 IPC는 제품의 로컬 프로필 화면에서만 변경을 허용한다.
 * 이름/서버/ID를 메인에서도 검증하며 임의 경로·설정 객체는 받지 않는다.
 * 준비 전 조회는 null, 변경은 명시적 오류다. 실패를 성공으로 닫지 않는다.
 */
export function registerProfileIpc(options:{getRuntime?:() => ProfileRuntime | null;close:() => void}): void {
  const getRuntime=options.getRuntime || getProfileRuntime;
  const expected=path.resolve(__dirname,'..','profiles.html');
  const isProfilePage=(url:string):boolean => {
    try {return path.resolve(fileURLToPath(url)).toLowerCase()===expected.toLowerCase();} catch {return false;}
  };
  const pendingPageSize=25;
  /** 미배정 카드 요약에 쓰는 숙제 이름과 초기화 규칙(주기별 합계). */
  const homeworkItems=()=>{
    const items=config.load().contentsCheckerItems || [];
    return [new Map(items.map(item=>[item.id,item.name])),new Map(items.map(item=>[item.id,item.resetRule]))] as const;
  };
  ipcMain.handle('play-profiles-get',(event,requestedPage:unknown) => {
    const runtime=getRuntime();if(!runtime)return null;
    const profilePage=event.senderFrame===event.sender.mainFrame && isProfilePage(event.senderFrame?.url || '');
    // 이전 버전이 쌓은, 배정해도 일지·숙제에 남지 않는 미배정 기록은 목록을 열 때 정리한다(pruneUnrecordedUnassigned).
    if(profilePage) {
      try {const pruned=runtime.service.pruneUnrecordedUnassigned();if(pruned)log(`[PROFILE] 기록이 남지 않는 미배정 기록 ${pruned}건 정리`);}
      catch(error) {log(`[PROFILE] 미배정 기록 정리 실패: ${String(error)}`);}
    }
    const status=runtime.service.status();
    if(!profilePage)return status;
    if(status.pendingReplay || runtime.service.isStorageMaintenanceActive() || !runtime.service.store.database.open)return {...status,homeworkProgress:null,pendingDetails:null};
    let homeworkProgress:import('../shared/playProfiles').PlayProfileStatus['homeworkProgress']=null;
    let pendingDetails:import('../shared/playProfiles').PlayProfileStatus['pendingDetails']=null;
    try {homeworkProgress=readProfileHomeworkProgress(runtime.service.store,status.profiles);}
    catch(error) {log(`[PROFILE] 숙제 현황 조회 실패, 프로필 선택 유지: ${String(error)}`);}
    const sessions=status.pendingSessions.filter(session=>session.sessionId!==status.sessionId);
    const index=typeof requestedPage==='number' && Number.isSafeInteger(requestedPage)
      ? Math.max(0,Math.min(requestedPage,Math.ceil(sessions.length/pendingPageSize)-1)) : 0;
    try {pendingDetails=readProfilePendingDetails(runtime.service.store,sessions.slice(index*pendingPageSize,(index+1)*pendingPageSize),...homeworkItems());}
    catch(error) {log(`[PROFILE] 미배정 기록 요약 조회 실패: ${String(error)}`);}
    return {...status,homeworkProgress,pendingDetails,pendingPage:{index,size:pendingPageSize}};
  });
  ipcMain.handle('play-profiles-pending-session',(event,id:unknown)=>{
    const runtime=getRuntime();
    if (event.senderFrame!==event.sender.mainFrame || !isProfilePage(event.senderFrame?.url || '') ||
      typeof id!=='string' || !/^[a-zA-Z0-9:_-]{1,128}$/.test(id) || !runtime) return null;
    const {service}=runtime;
    if (service.isStorageMaintenanceActive() || !service.store.database.open || id===service.currentSessionId) return null;
    const snapshot=service.store.pendingSessionSnapshot(id);
    if (!snapshot) return null;
    const detail=readProfilePendingDetails(service.store,[{sessionId:id,...snapshot}],...homeworkItems())[id];
    return {...detail,snapshotToken:snapshot.token};
  });
  const register=(channel:string,action:(runtime:ProfileRuntime,args:unknown[]) => PlayProfileResult | Promise<PlayProfileResult>) => {
    ipcMain.handle(channel,async (event,...args:unknown[]) => {
      const runtime=getRuntime();
      if (!runtime) throw new Error('프로필 기능을 준비하고 있습니다. 잠시 후 다시 열어 주세요.');
      try {
        if (!isProfilePage(event.senderFrame?.url || '')) throw new Error('프로필 관리 화면에서 실행해 주세요.');
        return await action(runtime,args);
      } catch (error) {return {success:false,error:error instanceof Error ? error.message : String(error),status:runtime.service.status()};}
    });
  };
  const id=(value:unknown):string => {
    if (typeof value!=='string' || !/^[a-zA-Z0-9:_-]{1,128}$/.test(value)) throw new Error('프로필을 다시 선택하세요.');
    return value;
  };
  const input=(name:unknown,server:unknown):[string,number] => {
    assertProfileName(name);
    if (!isProfileServer(server)) throw new Error('서버를 선택하세요.');
    return [name.normalize('NFC').trim(),server];
  };
  register('play-profiles-create',({service},[name,server,copy]) => service.create(...input(name,server),copy===undefined ? undefined : id(copy)));
  register('play-profiles-update',({service},[profileId,name,server]) => {
    if (name!==undefined) assertProfileName(name);
    if (server!==undefined && !isProfileServer(server)) throw new Error('서버를 선택하세요.');
    return service.update(id(profileId),name?.normalize('NFC').trim(),server);
  });
  register('play-profiles-select',({service,replay},[profileId]) => service.select(id(profileId),replay));
  register('play-profiles-delete',({service},[profileId]) => service.remove(id(profileId)));
  register('play-profiles-reorder',({service},[ids])=>{
    if(!Array.isArray(ids) || !ids.length || ids.length>10000)throw new Error('프로필 순서가 올바르지 않습니다.');
    return service.reorder(ids.map(value=>id(value)));
  });
  const snapshotToken=(value:unknown):string=>{
    if (typeof value!=='string' || !/^[a-f0-9]{64}$/.test(value)) throw new Error('대기 기록을 다시 확인해 주세요.');
    return value;
  };
  register('play-profiles-assign',({service,replay},[session,owner,token]) => service.assignSession(id(session),id(owner),snapshotToken(token),replay));
  register('play-profiles-release-orphaned',({service},[session,token])=>service.releaseOrphanedSession(id(session),snapshotToken(token)));
  register('play-profiles-ignore',({service},[session,token])=>service.ignoreSession(id(session),snapshotToken(token)));
  ipcMain.on('play-profiles-close',event => {if (isProfilePage(event.senderFrame?.url || '')) options.close();});
}
