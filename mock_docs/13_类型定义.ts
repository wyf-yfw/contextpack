// ContextPack mock 类型定义示例（示例数据）
export interface Contact {
  name: string;
  phone: string;
  email: string;
}

export interface ServiceConfig {
  name: string;
  endpoint: string;
  fallbackEndpoint: string;
  admin: Contact;
}

export const DEFAULT_CONTACT: Contact = {
  name: "张三",
  phone: "13800138000",
  email: "ops@huachen-mock.example.com",
};

export const DEFAULT_CONFIG: ServiceConfig = {
  name: "knowledge-gateway",
  endpoint: "http://10.20.30.40:8080/api/v1",
  fallbackEndpoint: "http://192.168.10.25:8080/api/v1",
  admin: DEFAULT_CONTACT,
};
