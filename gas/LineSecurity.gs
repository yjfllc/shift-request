// 自社便専用: GAS integration module (staging, not deployed).
// All public handlers must route through verified identity; never retain legacy bypass.
function shiftLineIdentity_(token) {
  if (typeof token !== 'string' || !token || token.length > 8192) throw Error('認証が必要です');
  const r = UrlFetchApp.fetch('https://api.line.me/oauth2/v2.1/verify', {
    method:'post', payload:{id_token:token,client_id:'2013329727'}, muteHttpExceptions:true
  });
  if(r.getResponseCode()!==200) throw Error('LINE認証に失敗しました');
  const v=JSON.parse(r.getContentText());
  if(v.aud!=='2013329727'||v.iss!=='https://access.line.me'||!v.sub||v.exp*1000<=Date.now()) throw Error('認証が無効です');
  return {id:v.sub,name:String(v.name||'')};
}
function shiftLinePermission_(identity, permission) {
  const p=PropertiesService.getScriptProperties();
  const raw=p.getProperty('SHIFT_USER_'+identity.id);
  const user=raw?JSON.parse(raw):null;
  if(!user||user.status!=='approved'||user[permission]!==true) throw Error('利用権限がありません');
  return user;
}
function shiftLinePush_(id,message) {
  const token=PropertiesService.getScriptProperties().getProperty('SHIFT_LINE_ACCESS_TOKEN');
  if(!token) throw Error('通知設定がありません');
  const r=UrlFetchApp.fetch('https://api.line.me/v2/bot/message/push',{
    method:'post',contentType:'application/json',headers:{Authorization:'Bearer '+token},
    payload:JSON.stringify({to:id,messages:[{type:'text',text:message}]}),muteHttpExceptions:true
  });
  if(r.getResponseCode()!==200) throw Error('LINE通知失敗: '+r.getResponseCode());
}
