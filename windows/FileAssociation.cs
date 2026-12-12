using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32;

namespace DxlRead
{
    public static class FileAssociation
    {
        private const string ProgId = "dxlread.Markdown";
        private const string AppKeyName = "dxlread.exe";
        private static readonly string[] Extensions = new string[] { ".md", ".markdown" };

        [DllImport("shell32.dll", CharSet = CharSet.Auto, SetLastError = true)]
        private static extern void SHChangeNotify(uint wEventId, uint uFlags, IntPtr dwItem1, IntPtr dwItem2);

        [DllImport("shlwapi.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern uint AssocQueryString(
            uint flags,
            uint str,
            string pszAssoc,
            string pszExtra,
            StringBuilder pszOut,
            ref uint pcchOut);

        private const uint SHCNE_ASSOCCHANGED = 0x08000000;
        private const uint SHCNF_IDLIST = 0x0000;
        private const uint ASSOCSTR_EXECUTABLE = 2;

        public static Dictionary<string, object> GetStatus()
        {
            string exePath = Process.GetCurrentProcess().MainModule.FileName;
            bool registered = false;
            bool defaultMatch = false;

            try
            {
                using (RegistryKey cmdKey = Registry.CurrentUser.OpenSubKey(@"Software\Classes\" + ProgId + @"\shell\open\command"))
                {
                    if (cmdKey != null)
                    {
                        string val = cmdKey.GetValue("") as string;
                        if (!string.IsNullOrEmpty(val) && val.IndexOf(exePath, StringComparison.OrdinalIgnoreCase) >= 0)
                        {
                            registered = true;
                        }
                    }
                }
            }
            catch
            {
            }

            try
            {
                string currentExe = QueryDefaultExecutable(".md");
                if (!string.IsNullOrEmpty(currentExe) &&
                    string.Equals(Path.GetFullPath(currentExe), Path.GetFullPath(exePath), StringComparison.OrdinalIgnoreCase))
                {
                    defaultMatch = true;
                }
            }
            catch
            {
            }

            Dictionary<string, object> result = new Dictionary<string, object>();
            result["registered"] = registered;
            result["defaultMatch"] = defaultMatch;
            result["exePath"] = exePath;
            return result;
        }

        public static Dictionary<string, object> Register()
        {
            string exePath = Process.GetCurrentProcess().MainModule.FileName;
            string openCmd = "\"" + exePath + "\" \"%1\"";
            string iconVal = "\"" + exePath + "\",0";

            using (RegistryKey progKey = Registry.CurrentUser.CreateSubKey(@"Software\Classes\" + ProgId))
            {
                progKey.SetValue("", "Markdown 文档 (dxlread)");
                progKey.SetValue("FriendlyTypeName", "Markdown 文档");
            }

            using (RegistryKey iconKey = Registry.CurrentUser.CreateSubKey(@"Software\Classes\" + ProgId + @"\DefaultIcon"))
            {
                iconKey.SetValue("", iconVal);
            }

            using (RegistryKey cmdKey = Registry.CurrentUser.CreateSubKey(@"Software\Classes\" + ProgId + @"\shell\open\command"))
            {
                cmdKey.SetValue("", openCmd);
            }

            using (RegistryKey appKey = Registry.CurrentUser.CreateSubKey(@"Software\Classes\Applications\" + AppKeyName))
            {
                appKey.SetValue("FriendlyAppName", "dxlread");
            }

            using (RegistryKey appCmdKey = Registry.CurrentUser.CreateSubKey(@"Software\Classes\Applications\" + AppKeyName + @"\shell\open\command"))
            {
                appCmdKey.SetValue("", openCmd);
            }

            using (RegistryKey supportedKey = Registry.CurrentUser.CreateSubKey(@"Software\Classes\Applications\" + AppKeyName + @"\SupportedTypes"))
            {
                for (int i = 0; i < Extensions.Length; i++)
                {
                    supportedKey.SetValue(Extensions[i], "");
                }
            }

            for (int i = 0; i < Extensions.Length; i++)
            {
                string ext = Extensions[i];
                using (RegistryKey extKey = Registry.CurrentUser.CreateSubKey(@"Software\Classes\" + ext))
                {
                    string existing = extKey.GetValue("") as string;
                    if (string.IsNullOrEmpty(existing) || string.Equals(existing, ProgId, StringComparison.OrdinalIgnoreCase))
                    {
                        extKey.SetValue("", ProgId);
                    }
                    extKey.SetValue("Content Type", "text/markdown");
                    extKey.SetValue("PerceivedType", "text");
                }

                using (RegistryKey owpKey = Registry.CurrentUser.CreateSubKey(@"Software\Classes\" + ext + @"\OpenWithProgids"))
                {
                    owpKey.SetValue(ProgId, "");
                }
            }

            SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, IntPtr.Zero, IntPtr.Zero);

            Dictionary<string, object> status = GetStatus();
            bool matched = (bool)status["defaultMatch"];
            status["message"] = matched
                ? "已成功关联 .md / .markdown，现在可以直接双击打开。"
                : "已注册 dxlread 到“打开方式”。因系统当前锁定了其他默认程序，请在“默认应用”或右键“打开方式”中选择 dxlread。";
            return status;
        }

        public static Dictionary<string, object> Unregister()
        {
            try
            {
                Registry.CurrentUser.DeleteSubKeyTree(@"Software\Classes\" + ProgId, false);
                Registry.CurrentUser.DeleteSubKeyTree(@"Software\Classes\Applications\" + AppKeyName, false);

                for (int i = 0; i < Extensions.Length; i++)
                {
                    string ext = Extensions[i];
                    using (RegistryKey extKey = Registry.CurrentUser.OpenSubKey(@"Software\Classes\" + ext, true))
                    {
                        if (extKey != null)
                        {
                            string existing = extKey.GetValue("") as string;
                            if (string.Equals(existing, ProgId, StringComparison.OrdinalIgnoreCase))
                            {
                                extKey.DeleteValue("", false);
                            }
                        }
                    }

                    using (RegistryKey owpKey = Registry.CurrentUser.OpenSubKey(@"Software\Classes\" + ext + @"\OpenWithProgids", true))
                    {
                        if (owpKey != null)
                        {
                            owpKey.DeleteValue(ProgId, false);
                        }
                    }
                }
            }
            catch
            {
            }

            SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, IntPtr.Zero, IntPtr.Zero);

            Dictionary<string, object> status = GetStatus();
            status["message"] = "已清理 dxlread 的 .md 文件关联。";
            return status;
        }

        public static void OpenDefaultAppsSettings()
        {
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo("ms-settings:defaultapps");
                psi.UseShellExecute = true;
                Process.Start(psi);
            }
            catch
            {
            }
        }

        private static string QueryDefaultExecutable(string ext)
        {
            uint len = 0;
            AssocQueryString(0, ASSOCSTR_EXECUTABLE, ext, "open", null, ref len);
            if (len == 0) return null;
            StringBuilder sb = new StringBuilder((int)len);
            uint hr = AssocQueryString(0, ASSOCSTR_EXECUTABLE, ext, "open", sb, ref len);
            if (hr != 0) return null;
            return sb.ToString();
        }
    }
}
