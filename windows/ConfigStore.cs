using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Web.Script.Serialization;

namespace DxlRead
{
    public static class ConfigStore
    {
        private static readonly UTF8Encoding Utf8NoBom = new UTF8Encoding(false);

        public static string GetPortableDataDir()
        {
            string exeDir = AppDomain.CurrentDomain.BaseDirectory;
            string portableDir = Path.Combine(exeDir, "data");
            try
            {
                Directory.CreateDirectory(portableDir);
                string probe = Path.Combine(portableDir, ".write_probe");
                File.WriteAllText(probe, "ok");
                File.Delete(probe);
                return portableDir;
            }
            catch
            {
                string fallback = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "dxlread");
                Directory.CreateDirectory(fallback);
                return fallback;
            }
        }

        private static string GetConfigPath()
        {
            return Path.Combine(GetPortableDataDir(), "config.json");
        }

        public static Dictionary<string, object> Load()
        {
            try
            {
                string path = GetConfigPath();
                if (!File.Exists(path))
                {
                    return new Dictionary<string, object>();
                }
                string json = File.ReadAllText(path, Encoding.UTF8);
                JavaScriptSerializer serializer = CreateSerializer();
                Dictionary<string, object> obj = serializer.Deserialize<Dictionary<string, object>>(json);
                return obj != null ? obj : new Dictionary<string, object>();
            }
            catch
            {
                return new Dictionary<string, object>();
            }
        }

        public static void Save(object configObj)
        {
            try
            {
                string path = GetConfigPath();
                JavaScriptSerializer serializer = CreateSerializer();
                string json = serializer.Serialize(configObj);
                File.WriteAllText(path, json, Utf8NoBom);
            }
            catch
            {
                // 静默忽略只读环境下的配置写入失败
            }
        }

        public static JavaScriptSerializer CreateSerializer()
        {
            JavaScriptSerializer s = new JavaScriptSerializer();
            s.MaxJsonLength = int.MaxValue;
            s.RecursionLimit = 100;
            return s;
        }
    }
}
