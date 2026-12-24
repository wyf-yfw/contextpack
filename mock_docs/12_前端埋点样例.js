// ContextPack mock 前端埋点示例（示例数据）
const API_ENDPOINT = "http://192.168.10.25:8080/collect";
const BACKUP_ENDPOINT = "http://10.20.30.40:8080/collect";
const CONTACT_PHONE = "13800138000";
const NOTIFY_EMAIL = "ops@huachen-mock.example.com";
const TEMP_TOKEN = "sk-jsMockToken1234567890abcdef";

export async function reportEvent(eventName, payload) {
  const body = {
    event: eventName,
    payload,
    contact: CONTACT_PHONE,
    notify: NOTIFY_EMAIL,
    ts: Date.now(),
  };
  return fetch(API_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${TEMP_TOKEN}`,
    },
    body: JSON.stringify(body),
  });
}
