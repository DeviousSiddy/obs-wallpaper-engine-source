# Intended to be dropped into an obs-plugintemplate checkout (which defines ${CMAKE_PROJECT_NAME},
# OBS::libobs and the install rules). See plugin/README.md.

set(plugin_sources
  src/plugin-main.c
  src/wallpaper-scan.c)

target_sources(${CMAKE_PROJECT_NAME} PRIVATE ${plugin_sources})

target_link_libraries(${CMAKE_PROJECT_NAME} OBS::libobs)

set_target_properties(${CMAKE_PROJECT_NAME} PROPERTIES
  PREFIX ""
  OUTPUT_NAME "obs-wallpaper-engine-source"
  FOLDER "plugins")

# locale strings
set(PLUGIN_LOCALE_DIR "${CMAKE_CURRENT_SOURCE_DIR}/data/locale")
if(EXISTS "${PLUGIN_LOCALE_DIR}")
  target_include_directories(${CMAKE_PROJECT_NAME} PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/src")
endif()
