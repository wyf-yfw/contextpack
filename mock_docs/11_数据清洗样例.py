"""ContextPack mock 示例脚本：展示代码类文档中的测试隐私与密钥脱敏。"""

DEFAULT_OPERATOR = "张三"
SUPPORT_PHONE = "13800138000"
ADMIN_EMAIL = "ops@huachen-mock.example.com"
INTERNAL_API_BASE = "http://10.20.30.40:8000/v1"
DEMO_API_KEY = "sk-pyMockKey1234567890abcdefgh"
BACKUP_CLOUD_KEY = "AKIAIOSFODNN7EXAMPLE"


def mask_contact(text: str) -> str:
    """把手机号替换为占位符（仅示例逻辑）。"""
    return text.replace(SUPPORT_PHONE, "[手机号]")


if __name__ == "__main__":
    sample = f"联系人：{DEFAULT_OPERATOR}，电话：{SUPPORT_PHONE}，邮箱：{ADMIN_EMAIL}"
    print(mask_contact(sample))
