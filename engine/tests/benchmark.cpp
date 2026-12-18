// Standalone microbenchmark. Build with student_store.cpp, -O2 -std=c++17 -Iinclude.
#include "peernest/student_store.h"
#include <algorithm>
#include <chrono>
#include <iostream>
#include <string>
#include <vector>
using namespace peernest;

int main() {
    for (int count : {1000, 10000, 50000}) {
        StudentStore store;
        for (int i = 0; i <= count; ++i) {
            Student s;
            s.id = std::to_string(i);
            s.name = "Student " + std::to_string(i % 500);
            s.skills = {"cpp", "topic" + std::to_string(i % 8)};
            s.interests = {i % 3 ? "study" : "project"};
            store.addStudent(std::move(s));
        }
        std::vector<double> ms;
        for (int trial = 0; trial < 13; ++trial) {
            auto start = std::chrono::steady_clock::now();
            auto top = store.recommendStudents("0", 10);
            auto end = std::chrono::steady_clock::now();
            if (top.size() != 10 || top.front().score != 21) return 1;
            if (trial >= 2)
                ms.push_back(std::chrono::duration<double, std::milli>(end-start).count());
        }
        std::sort(ms.begin(), ms.end());
        std::cout << count << " matches, top 10 median " << ms[ms.size()/2] << " ms\n";
    }
}
