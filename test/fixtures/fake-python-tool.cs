// Stand-in for py.exe, python.exe and winget.exe in voice-setup.test.js.
// What it pretends to be comes from its own file name. It never installs or
// downloads anything; it records its arguments in FAKE_STATE\calls.log.
using System;
using System.IO;
using System.Linq;
using System.Reflection;

class FakePythonTool
{
    static string Env(string name) { return Environment.GetEnvironmentVariable(name) ?? ""; }

    static int Exit(string name)
    {
        int code;
        return int.TryParse(Env(name), out code) ? code : 0;
    }

    static int Fail(string message, int code) { Console.Error.WriteLine(message); return code; }

    static int Main(string[] args)
    {
        string self = Assembly.GetExecutingAssembly().Location;
        string name = Path.GetFileNameWithoutExtension(self).ToLowerInvariant();
        string here = Path.GetDirectoryName(self);
        string state = Env("FAKE_STATE");
        string marker = Path.Combine(state, "has312");
        File.AppendAllText(Path.Combine(state, "calls.log"), name + " " + string.Join(" ", args) + "\n");

        if (name == "winget")
        {
            if (Exit("FAKE_WINGET_EXIT") != 0) return Fail("winget: install failed", Exit("FAKE_WINGET_EXIT"));
            File.WriteAllText(marker, "");
            string target = Path.Combine(Env("LOCALAPPDATA"), @"Programs\Python\Python312");
            Directory.CreateDirectory(target);
            File.Copy(self, Path.Combine(target, "python.exe"), true);
            File.WriteAllText(Path.Combine(target, "version.txt"), "3.12");
            return 0;
        }

        string version;
        if (name == "py")
        {
            if (!args.Contains("-3.12") || !File.Exists(marker)) return Fail("No suitable Python runtime found", 103);
            version = "3.12";
        }
        else
        {
            string[] places = { Path.Combine(here, "version.txt"), Path.Combine(here, @"..\version.txt") };
            string found = places.FirstOrDefault(File.Exists);
            version = found == null ? "alias" : File.ReadAllText(found).Trim();
            // The Microsoft Store stub that every fresh Windows has on PATH.
            if (version == "alias") return Fail("Python was not found; run without arguments to install from the Microsoft Store.", 9009);
        }

        if (args.Contains("-c") && !args.Contains("pip"))
        {
            // Same shape the real probe prints: version|platform|install folder.
            Console.WriteLine(version.Contains("|") ? version : version + "|win-amd64|'C:/Python'");
            return 0;
        }
        if (args.Contains("venv"))
        {
            if (Exit("FAKE_VENV_EXIT") != 0) return Fail("venv failed", Exit("FAKE_VENV_EXIT"));
            string venv = args.Last();
            Directory.CreateDirectory(Path.Combine(venv, "Scripts"));
            File.Copy(self, Path.Combine(venv, @"Scripts\python.exe"), true);
            File.WriteAllText(Path.Combine(venv, "version.txt"), version);
            return 0;
        }
        if (args.Contains("pip"))
        {
            // pip warns on stderr all the time; a warning is not a failure.
            Console.Error.WriteLine("WARNING: harmless pip chatter");
            return args.Contains("-r") ? Exit("FAKE_PIP_EXIT") : 0;
        }
        return Exit("FAKE_PREPARE_EXIT");
    }
}
