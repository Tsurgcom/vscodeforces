import java.io.FileInputStream;

/** Runs a solution with its input from a file, because the debugger has no setting for that. */
class CodeforcesInput {
    public static void main(String[] args) throws Throwable {
        System.setIn(new FileInputStream(System.getenv("CODEFORCES_INPUT")));
        var main = Class.forName(args[0]).getDeclaredMethod("main", String[].class);
        main.setAccessible(true);
        main.invoke(null, (Object) new String[0]);
    }
}
